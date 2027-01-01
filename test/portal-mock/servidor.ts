/**
 * Portal simulado (M1): servidor HTTP local que reproduce el ciclo de un
 * portal de facturación real con FALLOS INYECTABLES, para ejercer los 15
 * casos de aceptación de §11.1 de forma determinista:
 *
 *   normal          — comportamiento correcto (emisión con retardo corto)
 *   emision_lenta   — la emisión tarda 3 s: el conector hace timeout DESPUÉS
 *                     de enviar (resultado incierto; el portal sí emite)
 *   portal_caido    — 503 en todo (transitorio)
 *   sesion_expirada — 401 en todo (intervención humana)
 *   xml_caido       — XML no disponible (503 solo en /xml)
 *   pdf_caido       — PDF no disponible (503 solo en /pdf)
 *   respuesta_rara  — 200 con cuerpo no interpretable en emitir
 *
 * Contabilidad: número de emisiones reales, emisiones por folio y
 * concurrencia máxima observada en /api/emitir (para probar exclusividad
 * de sesión y paralelismo del scheduler).
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export type Modo =
  | 'normal' | 'emision_lenta' | 'portal_caido' | 'sesion_expirada'
  | 'xml_caido' | 'pdf_caido' | 'respuesta_rara';

export interface Estadisticas {
  modo: Modo;
  emisiones: number;
  maxConcurrentes: number;
  activos: number;
  porFolio: Record<string, string>;
}

export interface PortalMock {
  url: string;
  puerto: number;
  setModo(modo: Modo): void;
  modo(): Modo;
  stats(): Estadisticas;
  reset(): void;
  cerrar(): Promise<void>;
}

interface EmisionRegistrada {
  uuid: string;
  folio: string;
  total: number;
  receptorRfc: string;
}

const RETARDO_NORMAL_MS = 120;
const RETARDO_LENTO_MS = 3000;

function dormir(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function construirXml(d: EmisionRegistrada): string {
  const subtotal = d.total / 1.16;
  const iva = d.total - subtotal;
  const f = (n: number) => n.toFixed(2);
  return `<?xml version="1.0" encoding="UTF-8"?>
<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital" Version="4.0" Serie="M" Folio="${d.folio}" Fecha="${new Date().toISOString()}" SubTotal="${f(subtotal)}" Moneda="MXN" Total="${f(d.total)}" TipoDeComprobante="I" Exportacion="01" MetodoPago="PUE" LugarExpedicion="37000">
  <cfdi:Emisor Rfc="MOK123456ABC" Nombre="GASOMOCK DEMO SA DE CV" RegimenFiscal="601"/>
  <cfdi:Receptor Rfc="${d.receptorRfc.toUpperCase()}" Nombre="RECEPTOR DEMO" DomicilioFiscalReceptor="37000" RegimenFiscalReceptor="612" UsoCFDI="G03"/>
  <cfdi:Conceptos><cfdi:Concepto ClaveProdServ="01010101" Cantidad="1" ClaveUnidad="H87" Descripcion="CONSUMO DEMO" ValorUnitario="${f(subtotal)}" Importe="${f(subtotal)}" ObjetoImp="02"/></cfdi:Conceptos>
  <cfdi:Impuestos TotalImpuestosTrasladados="${f(iva)}"><cfdi:Traslados><cfdi:Traslado Base="${f(subtotal)}" Impuesto="002" TipoFactor="Tasa" TasaOCuota="0.160000" Importe="${f(iva)}"/></cfdi:Traslados></cfdi:Impuestos>
  <cfdi:Complemento><tfd:TimbreFiscalDigital Version="1.1" UUID="${d.uuid}" FechaTimbrado="${new Date().toISOString()}" RfcProvCertif="MOCK888888XXX" SelloCFD="SELLO_DEMO" NoCertificadoSAT="00001000000504465028" SelloSAT="SELLO_SAT_DEMO"/></cfdi:Complemento>
</cfdi:Comprobante>`;
}

const PDF_DEMO = Buffer.from('%PDF-1.4\n% Gasomock — representación impresa demo\n%%EOF\n', 'latin1');

async function leerCuerpo(req: IncomingMessage): Promise<string> {
  const trozos: Buffer[] = [];
  for await (const t of req) trozos.push(t as Buffer);
  return Buffer.concat(trozos).toString('utf8');
}

function json(res: import('node:http').ServerResponse, codigo: number, cuerpo: unknown): void {
  res.writeHead(codigo, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(cuerpo));
}

export async function crearPortalMock(puerto = 0): Promise<PortalMock> {
  let modo: Modo = 'normal';
  const porFolio = new Map<string, EmisionRegistrada>();
  const porUuid = new Map<string, EmisionRegistrada>();
  let emisiones = 0;
  let activos = 0;
  let maxConcurrentes = 0;

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const ruta = url.pathname;
    try {
      // ── Endpoints de control ────────────────────────────────────────
      if (req.method === 'POST' && ruta === '/admin/modo') {
        modo = (JSON.parse(await leerCuerpo(req)) as { modo: Modo }).modo;
        return json(res, 200, { ok: true, modo });
      }
      if (req.method === 'POST' && ruta === '/admin/reset') {
        modo = 'normal';
        porFolio.clear();
        porUuid.clear();
        emisiones = 0;
        activos = 0;
        maxConcurrentes = 0;
        return json(res, 200, { ok: true });
      }
      if (req.method === 'GET' && ruta === '/admin/stats') {
        return json(res, 200, {
          modo, emisiones, maxConcurrentes, activos,
          porFolio: Object.fromEntries([...porFolio.entries()].map(([f, d]) => [f, d.uuid])),
        });
      }

      // ── Fallos globales inyectables ──────────────────────────────────
      if (modo === 'portal_caido') {
        return json(res, 503, { error: 'PORTAL_EN_MANTENIMIENTO' });
      }
      if (modo === 'sesion_expirada') {
        return json(res, 401, { error: 'SESION_EXPIRADA' });
      }

      // ── API del portal ───────────────────────────────────────────────
      if (req.method === 'GET' && ruta === '/api/verificar') {
        const folio = url.searchParams.get('folio') ?? '';
        const previa = porFolio.get(folio);
        if (previa) return json(res, 200, { status: '2', uuid: previa.uuid, mensajeValidacion: 'ticket ya facturado' });
        if (folio === 'NOEXISTE') return json(res, 200, { status: '3', mensajeValidacion: 'ticket no existe' });
        return json(res, 200, { status: '0', mensajeValidacion: 'ticket válido' });
      }

      if (req.method === 'POST' && ruta === '/api/emitir') {
        activos++;
        maxConcurrentes = Math.max(maxConcurrentes, activos);
        try {
          const crudo = await leerCuerpo(req);
          await dormir(modo === 'emision_lenta' ? RETARDO_LENTO_MS : RETARDO_NORMAL_MS);
          if (modo === 'respuesta_rara') {
            res.writeHead(200, { 'Content-Type': 'text/plain' });
            res.end('OK-PROCEDIDO-SIN-JSON');
            return;
          }
          const parsed = JSON.parse(crudo || '{}') as { folio?: string; total?: number; receptorRfc?: string };
          const folio = parsed.folio ?? '';
          const previa = porFolio.get(folio);
          if (previa) {
            return json(res, 200, { exito: false, codigo: 'YA_FACTURADO', uuid: previa.uuid });
          }
          const registro: EmisionRegistrada = {
            uuid: randomUUID(),
            folio,
            total: Number(parsed.total ?? 0),
            receptorRfc: parsed.receptorRfc ?? 'XAXX010101000',
          };
          porFolio.set(folio, registro);
          porUuid.set(registro.uuid, registro);
          emisiones++;
          return json(res, 200, { exito: true, uuid: registro.uuid });
        } finally {
          activos--;
        }
      }

      if (req.method === 'GET' && ruta === '/api/consulta') {
        const folio = url.searchParams.get('folio') ?? '';
        const previa = porFolio.get(folio);
        return json(res, 200, previa ? { encontrado: true, uuid: previa.uuid } : { encontrado: false });
      }

      const matchXml = ruta.match(/^\/api\/xml\/([0-9a-fA-F-]{36})$/);
      if (req.method === 'GET' && matchXml) {
        if (modo === 'xml_caido') return json(res, 503, { error: 'XML_NO_DISPONIBLE' });
        const registro = porUuid.get(matchXml[1]);
        if (!registro) return json(res, 404, { error: 'UUID_DESCONOCIDO' });
        res.writeHead(200, { 'Content-Type': 'application/xml' });
        res.end(construirXml(registro));
        return;
      }

      const matchPdf = ruta.match(/^\/api\/pdf\/([0-9a-fA-F-]{36})$/);
      if (req.method === 'GET' && matchPdf) {
        if (modo === 'pdf_caido') return json(res, 503, { error: 'PDF_NO_DISPONIBLE' });
        const registro = porUuid.get(matchPdf[1]);
        if (!registro) return json(res, 404, { error: 'UUID_DESCONOCIDO' });
        res.writeHead(200, { 'Content-Type': 'application/pdf' });
        res.end(PDF_DEMO);
        return;
      }

      return json(res, 404, { error: 'RUTA_DESCONOCIDA' });
    } catch {
      if (!res.headersSent) return json(res, 500, { error: 'ERROR_INTERNO_MOCK' });
    }
  });

  return new Promise((resolver) => {
    server.listen(puerto, '127.0.0.1', () => {
      const direccion = server.address() as { port: number };
      const url = `http://127.0.0.1:${direccion.port}`;
      resolver({
        url,
        puerto: direccion.port,
        setModo: (m) => { modo = m; },
        modo: () => modo,
        stats: () => ({
          modo, emisiones, maxConcurrentes, activos,
          porFolio: Object.fromEntries([...porFolio.entries()].map(([f, d]) => [f, d.uuid])),
        }),
        reset: () => {
          modo = 'normal';
          porFolio.clear();
          porUuid.clear();
          emisiones = 0;
          activos = 0;
          maxConcurrentes = 0;
        },
        cerrar: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

/** Ejecutable standalone: node --import tsx test/portal-mock/servidor.ts --port 4010 */
const esPrincipal = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (esPrincipal) {
  const puertoIdx = process.argv.indexOf('--port');
  const puerto = puertoIdx === -1 ? 4010 : Number(process.argv[puertoIdx + 1]);
  crearPortalMock(puerto).then((mock) => {
    console.log(`🧪 Portal mock escuchando en ${mock.url} (modo normal)`);
    process.on('SIGINT', () => {
      mock.cerrar().then(() => process.exit(0));
    });
  });
}
