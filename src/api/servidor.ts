/**
 * API HTTP de la plataforma — el backend que consume el frontend/Twilio
 * (semana 1). Sin framework: node:http con router propio, JSON puro y
 * autenticación por API key (X-API-Key / Authorization: Bearer).
 *
 * Endpoints:
 *   GET  /healthz
 *   GET  /api/receptores                        lista de perfiles
 *   POST /api/receptores                        registrar/actualizar perfil
 *   POST /api/tickets                           ingresar ticket (detecta
 *        comercio por texto OCR si no se envía; ?esperar=1 resuelve en línea)
 *   GET  /api/solicitudes?rfc=                  bandeja del receptor
 *   GET  /api/solicitudes/:id                   detalle + línea de tiempo
 *   GET  /api/solicitudes/:id/documentos/:tipo  descarga XML/PDF
 *   GET  /api/admin/avisos                      pendientes del operador
 *   POST /api/admin/avisos/:id/atender           atender aviso
 *   GET  /api/metricas                          cobertura del producto
 *
 * Seguridad: exige API_CLAVE (arranca en rechazo si falta); cuerpos JSON
 * limitados; los documentos se sirven por solicitud+tipo (sin rutas de
 * archivo). El worker de la cola corre aparte (npm run worker), o se
 * resuelve en línea con ?esperar=1.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { abrirDb, type DB } from '../cola/db';
import { drenarCola } from '../cola/worker';
import { crearRegistro } from '../conectores/registro';
import { CanalConsola } from '../canales/consola';
import { listarReceptores, obtenerReceptor, registrarReceptor, solicitarFacturaReceptor, solicitudesDeReceptor } from '../receptores/receptores';
import { obtenerSolicitud, listarEventos } from '../nucleo/solicitudes';
import { ErrorIntervencionHumana } from '../nucleo/errores';
import { documentosDe, obtenerDocumento } from '../documentos/documentStore';
import { atenderAviso, avisosPendientes } from '../avisos/avisos';
import { trabajosSuspendidos } from '../cola/colaDurable';
import { calcularMetricas } from '../metricas/metricas';
import { detectarComercio, resumenCatalogo } from '../conectores/catalogo';
import type { Deps } from '../nucleo/orquestador';
import type { Solicitud } from '../nucleo/modelo';

const MAX_CUERPO = 1_000_000; // 1 MB

export interface OpcionesApi {
  puerto?: number;
  host?: string;
  apiClave: string;
  db: DB;
  deps: Deps;
}

function json(res: ServerResponse, codigo: number, cuerpo: unknown): void {
  const texto = JSON.stringify(cuerpo);
  res.writeHead(codigo, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(texto) });
  res.end(texto);
}

async function leerJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const trozos: Buffer[] = [];
  let n = 0;
  for await (const t of req) {
    n += (t as Buffer).length;
    if (n > MAX_CUERPO) throw new Error('CUERPO_EXCEDE_LIMITE');
    trozos.push(t as Buffer);
  }
  if (trozos.length === 0) return {};
  return JSON.parse(Buffer.concat(trozos).toString('utf8')) as Record<string, unknown>;
}

function vistaSolicitud(db: DB, s: Solicitud) {
  const docs = documentosDe(db, s.id).map((d) => ({ tipo: d.tipo, tamano: d.tamano, hash: d.hash.slice(0, 16) }));
  return {
    id: s.id, comercio: s.comercio, folio: s.ticket.folio, estacion: s.ticket.estacion,
    total: s.ticket.total, fecha: s.ticket.fecha, receptorRfc: s.receptor.rfc,
    estado: s.estado, uuid: s.uuid, motivoHumano: s.motivoHumano, creadoEn: s.creadoEn,
    documentos: docs,
  };
}

export function crearServidorApi(opts: OpcionesApi): { servidor: Server; url: string } {
  const { db, deps } = opts;

  function autorizado(req: IncomingMessage): boolean {
    const clave =
      req.headers['x-api-key'] ??
      (typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')
        ? req.headers.authorization.slice(7)
        : undefined);
    return clave === opts.apiClave;
  }

  async function resolverEnLinea(solicitudId: string, esperaMs: number): Promise<void> {
    const fin = Date.now() + esperaMs;
    while (Date.now() < fin) {
      await drenarCola(db, deps);
      const s = obtenerSolicitud(db, solicitudId);
      if (s && ['COMPLETED', 'FAILED_FINAL', 'AWAITING_HUMAN'].includes(s.estado)) return;
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  const servidor = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const ruta = url.pathname;
      const metodo = req.method ?? 'GET';

      try {
        if (ruta === '/healthz' && metodo === 'GET') {
          return json(res, 200, { ok: true, ts: new Date().toISOString() });
        }
        if (!autorizado(req)) return json(res, 401, { error: 'no autorizado' });

        // ── Receptores ────────────────────────────────────────────────
        if (ruta === '/api/receptores' && metodo === 'GET') {
          return json(res, 200, { receptores: listarReceptores(db) });
        }
        if (ruta === '/api/receptores' && metodo === 'POST') {
          const c = await leerJson(req);
          const { receptor, yaExistia } = registrarReceptor(db, {
            rfc: String(c.rfc ?? ''), razonSocial: String(c.razonSocial ?? c.razon_social ?? ''),
            cp: String(c.cp ?? ''), regimen: String(c.regimen ?? ''),
            usoCfdi: String(c.usoCfdi ?? c.uso_cfdi ?? ''), email: String(c.email ?? ''),
          });
          return json(res, yaExistia ? 200 : 201, { receptor, yaExistia });
        }

        // ── Tickets (ingreso) ─────────────────────────────────────────
        if (ruta === '/api/tickets' && metodo === 'POST') {
          const c = await leerJson(req);
          const rfc = String(c.rfc ?? '');
          if (!obtenerReceptor(db, rfc)) {
            return json(res, 422, { error: 'receptor no registrado', detalle: `registra primero el RFC ${rfc}` });
          }
          let comercio = typeof c.comercio === 'string' ? c.comercio : undefined;
          let deteccion: string[] | undefined;
          if (!comercio && typeof c.textoOCR === 'string') {
            const candidatos = detectarComercio(c.textoOCR);
            if (candidatos.length === 0) {
              return json(res, 422, { error: 'comercio no identificado', detalle: 'envía comercio o textoOCR con el contenido del ticket' });
            }
            comercio = candidatos[0].nombre;
            deteccion = candidatos.slice(0, 3).map((x) => `${x.nombre} (${x.rfcEmisor})`);
          }
          if (!comercio) {
            return json(res, 422, { error: 'comercio requerido', detalle: 'envía comercio o textoOCR' });
          }
          const eventoId = typeof c.eventoId === 'string' ? c.eventoId : `api_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          let solicitudId: string;
          try {
            const { solicitud } = solicitarFacturaReceptor(db, deps, {
              eventoOrigenId: eventoId,
              ticket: {
                comercio,
                folio: String(c.folio ?? ''),
                estacion: String(c.estacion ?? ''),
                fecha: typeof c.fecha === 'string' ? c.fecha : new Date().toISOString().slice(0, 10),
                total: Number(c.total ?? 0),
                // Desglose por línea del OCR (opcional; la emisión propia lo exige coherente con total)
                ...(Array.isArray(c.conceptos) && c.conceptos.length > 0
                  ? {
                      conceptos: (c.conceptos as Array<Record<string, unknown>>).map((x) => ({
                        claveProdServ: String(x.claveProdServ ?? x.clave_prod_serv ?? '01010101'),
                        cantidad: Number(x.cantidad ?? 1),
                        claveUnidad: String(x.claveUnidad ?? x.clave_unidad ?? 'H87'),
                        descripcion: String(x.descripcion ?? 'VENTA'),
                        valorUnitario: Number(x.valorUnitario ?? x.valor_unitario ?? 0),
                        objetoImp: (x.objetoImp ?? x.objeto_imp ?? '02') as '01' | '02' | '03',
                      })),
                    }
                  : {}),
              },
              rfc,
            });
            solicitudId = solicitud.id;
          } catch (e) {
            if (e instanceof ErrorIntervencionHumana) {
              // p. ej. SIN_CONECTOR: la solicitud queda registrada como demanda
              // pendiente de humano (el aviso visible es la bandeja/admin).
              const fila = db.prepare('SELECT id FROM solicitudes WHERE evento_origen_id = ?').get(eventoId) as { id: string } | undefined;
              if (fila) {
                return json(res, 201, { solicitud: vistaSolicitud(db, obtenerSolicitud(db, fila.id)!), deteccion, pendiente: e.motivo });
              }
            }
            throw e;
          }
          if (url.searchParams.get('esperar') === '1') {
            await resolverEnLinea(solicitudId, 120_000);
          }
          return json(res, 201, { solicitud: vistaSolicitud(db, obtenerSolicitud(db, solicitudId)!), deteccion });
        }

        // ── Solicitudes ───────────────────────────────────────────────
        if (ruta === '/api/solicitudes' && metodo === 'GET') {
          const rfc = url.searchParams.get('rfc');
          const lista = rfc ? solicitudesDeReceptor(db, rfc) : [];
          return json(res, 200, { solicitudes: lista.map((s) => vistaSolicitud(db, s)) });
        }
        const mDetalle = ruta.match(/^\/api\/solicitudes\/([^/]+)$/);
        if (mDetalle && metodo === 'GET') {
          const s = obtenerSolicitud(db, mDetalle[1]);
          if (!s) return json(res, 404, { error: 'solicitud no encontrada' });
          return json(res, 200, {
            solicitud: vistaSolicitud(db, s),
            timeline: listarEventos(db, s.id).map((e) => ({
              estado: e.estadoNuevo, detalle: e.detalle, ts: e.creadoEn,
            })),
          });
        }
        const mDoc = ruta.match(/^\/api\/solicitudes\/([^/]+)\/documentos\/(XML|PDF)$/);
        if (mDoc && metodo === 'GET') {
          const doc = obtenerDocumento(db, mDoc[1], mDoc[2] as 'XML' | 'PDF');
          if (!doc) return json(res, 404, { error: 'documento no encontrado' });
          res.writeHead(200, {
            'content-type': doc.mime,
            'content-disposition': `attachment; filename="factura_${doc.uuid}.${mDoc[2].toLowerCase()}"`,
          });
          return res.end(doc.contenido);
        }

        // ── Administrador ─────────────────────────────────────────────
        if (ruta === '/api/admin/avisos' && metodo === 'GET') {
          return json(res, 200, {
            avisos: avisosPendientes(db),
            trabajosSuspendidos: trabajosSuspendidos(db).map((t) => ({
              id: t.id, solicitudId: t.solicitudId, intentos: t.intentos, error: t.ultimoError,
            })),
          });
        }
        const mAte = ruta.match(/^\/api\/admin\/avisos\/(\d+)\/atender$/);
        if (mAte && metodo === 'POST') {
          const ok = atenderAviso(db, Number(mAte[1]));
          return json(res, ok ? 200 : 404, ok ? { atendido: true } : { error: 'aviso no encontrado o ya atendido' });
        }

        // ── Métricas y catálogo ───────────────────────────────────────
        if (ruta === '/api/metricas' && metodo === 'GET') {
          const cat = resumenCatalogo();
          const habilitados = [...new Set((db.prepare('SELECT DISTINCT conector_id FROM solicitudes WHERE conector_id IS NOT NULL').all() as Array<{ conector_id: string }>).map((r) => r.conector_id))];
          return json(res, 200, { ...calcularMetricas(db, habilitados.length, cat.total), catalogoCategorias: cat.porCategoria });
        }
        if (ruta === '/api/catalogo' && metodo === 'GET') {
          const q = url.searchParams.get('texto');
          return json(res, 200, q ? { coincidencias: detectarComercio(q) } : { resumen: resumenCatalogo() });
        }

        return json(res, 404, { error: 'ruta no encontrada', ruta });
      } catch (e) {
        const mensaje = e instanceof Error ? e.message : String(e);
        const codigo = /PERFIL_INVALIDO|RECEPTOR_NO_REGISTRADO|falta/i.test(mensaje) ? 422 : 500;
        return json(res, codigo, { error: mensaje });
      }
    })();
  });

  const puerto = opts.puerto ?? 3000;
  return { servidor, url: `http://${opts.host ?? '127.0.0.1'}:${puerto}` };
}

/** Arranque standalone: npm run api -- --puerto 3000 */
export async function iniciarApiDeEntorno(): Promise<{ servidor: Server; url: string; cerrar(): Promise<void> }> {
  const apiClave = process.env.API_CLAVE;
  if (!apiClave) throw new Error('API_CLAVE no configurada — el servidor rechaza arrancar sin autenticación (ver .env.example)');
  const argPuerto = process.argv.indexOf('--puerto');
  const puertoArg = argPuerto >= 0 ? Number(process.argv[argPuerto + 1]) : NaN;
  const puerto = Number(process.env.API_PUERTO ?? '') || (Number.isFinite(puertoArg) ? puertoArg : 3000);
  const db = abrirDb(process.env.API_DB ?? 'data/plataforma.db');
  const deps: Deps = { registro: crearRegistro({}), canal: new CanalConsola(), log: () => undefined };
  const { servidor, url } = crearServidorApi({ puerto, apiClave, db, deps });
  await new Promise<void>((r) => servidor.listen(puerto, () => r()));
  return { servidor, url, cerrar: () => new Promise<void>((r) => servidor.close(() => { db.close(); r(); })) };
}
