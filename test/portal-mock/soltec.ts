/**
 * Portal simulado con la FORMA de Soltec (facturasoltec.com) — M2.
 *
 * Reproduce el flujo observado con el observador el 31-dic-2026
 * (docs/hallazgos/soltec-similares.md): formularios de página completa
 * POST → redirección 303, sin SPA ni CAPTCHA:
 *
 *   GET  /                                        → pantalla de tienda (ClaveSimi)
 *   POST /inicio/validaFacturaEnLinea             → 303 → captura del código
 *   POST /inicio/validaDatosTicketPruebas         → 303 → formulario fiscal
 *   POST /inicio/guardaDatosTicket                → 303 → generación
 *   GET  /inicio/genera_factura_en_linea_dynamodb/{id}
 *   GET  /inicio/edita_factura/{id}/{folio}       → confirmación
 *   POST /inicio/actualizaDatosTicket             → 303 → pantalla final
 *   GET  /inicio/ticket_en_datos_ticket/{id}/{folio} → CFDI + descargas
 *
 * NO es el portal real: verifica la MAQUINARIA del conector (selectores,
 * contrato, núcleo transaccional) sin emitir CFDI reales ni tocar servidores
 * de terceros. El mapeo fino contra el portal real se valida en la corrida
 * controlada (evidencia por corrida en data/evidencia/soltec-conector/).
 *
 * Reanudabilidad nativa (patrón ISSUE_UNKNOWN del diseño): un ticket ya
 * facturado vuelve a validar directo a la pantalla final — reintentar la
 * confirmación no duplica la emisión (idDatosTicket es idempotente).
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';

export interface TicketSoltecSimulado {
  codigoBarras: string;
  total: number;
}

export interface EstadisticasSoltec {
  emisiones: number;
  foliosFacturados: string[];
}

interface RegistroTicket {
  codigoBarras: string;
  total: number;
  sucursal: string;
  receptorRfc: string;
  razonSocial: string;
  idDatos: number | null;
  uuid: string | null;
}

export interface PortalSoltec {
  url: string;
  puerto: number;
  stats(): EstadisticasSoltec;
  cerrar(): Promise<void>;
}

const ID_EMPRESA = 25;
const REGIMENES: Array<[string, string]> = [
  ['605', '605 Sueldos y salarios e ingresos asimilados'],
  ['612', '612 Actividad empresarial y profesional'],
  ['626', '626 Régimen simplificado de confianza'],
];
const USOS: Array<[string, string]> = [
  ['G03', 'G03 Gastos en general'],
  ['S01', 'S01 Sin efectos fiscales'],
];
const FORMAS_PAGO: Array<[string, string]> = [
  ['01', '01 Efectivo'],
  ['04', '04 Tarjeta de crédito'],
  ['28', '28 Tarjeta de débito'],
];

function pagina(titulo: string, cuerpo: string): string {
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><title>${titulo}</title></head>
<body><main>${cuerpo}</main></body></html>`;
}

function seleccion(name: string, opciones: Array<[string, string]>): string {
  return `<label>${name}<select name="${name}">${opciones.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>`;
}

function construirXml(r: RegistroTicket): string {
  const subtotal = r.total / 1.16;
  const iva = r.total - subtotal;
  const f = (n: number) => n.toFixed(2);
  return `<?xml version="1.0" encoding="UTF-8"?>
<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital" Version="4.0" Serie="SIM" Folio="${r.codigoBarras}" Fecha="${new Date().toISOString()}" SubTotal="${f(subtotal)}" Moneda="MXN" Total="${f(r.total)}" TipoDeComprobante="I" Exportacion="01" MetodoPago="PUE" LugarExpedicion="37000">
  <cfdi:Emisor Rfc="SIM123456ABC" Nombre="FARMACIAS SIMILARES DEMO SA DE CV" RegimenFiscal="601"/>
  <cfdi:Receptor Rfc="${r.receptorRfc.toUpperCase()}" Nombre="RECEPTOR DEMO" DomicilioFiscalReceptor="37000" RegimenFiscalReceptor="612" UsoCFDI="G03"/>
  <cfdi:Conceptos><cfdi:Concepto ClaveProdServ="01010101" Cantidad="1" ClaveUnidad="H87" Descripcion="COMPRA DEMO SIMILARES" ValorUnitario="${f(subtotal)}" Importe="${f(subtotal)}" ObjetoImp="02"/></cfdi:Conceptos>
  <cfdi:Impuestos TotalImpuestosTrasladados="${f(iva)}"><cfdi:Traslados><cfdi:Traslado Base="${f(subtotal)}" Impuesto="002" TipoFactor="Tasa" TasaOCuota="0.160000" Importe="${f(iva)}"/></cfdi:Traslados></cfdi:Impuestos>
  <cfdi:Complemento><tfd:TimbreFiscalDigital Version="1.1" UUID="${r.uuid}" FechaTimbrado="${new Date().toISOString()}" RfcProvCertif="MOCK888888XXX" SelloCFD="SELLO_DEMO" NoCertificadoSAT="00001000000504465028" SelloSAT="SELLO_SAT_DEMO"/></cfdi:Complemento>
</cfdi:Comprobante>`;
}

const PDF_DEMO = Buffer.from('%PDF-1.4\n% Soltec simulado — representación impresa demo\n%%EOF\n', 'latin1');

async function leerCuerpo(req: IncomingMessage): Promise<URLSearchParams> {
  const trozos: Buffer[] = [];
  for await (const t of req) trozos.push(t as Buffer);
  return new URLSearchParams(Buffer.concat(trozos).toString('utf8'));
}

function html(res: ServerResponse, codigo: number, cuerpo: string): void {
  res.writeHead(codigo, { 'content-type': 'text/html; charset=utf-8', 'x-portal-simulado': '1' });
  res.end(cuerpo);
}

function redirigir(res: ServerResponse, ubicacion: string): void {
  res.writeHead(303, { location: ubicacion, 'x-portal-simulado': '1' });
  res.end();
}

export function crearPortalSoltec(puerto = 0, tickets: TicketSoltecSimulado[] = []): Promise<PortalSoltec> {
  const porCodigo = new Map<string, RegistroTicket>();
  const porId = new Map<number, RegistroTicket>();
  for (const t of tickets) {
    porCodigo.set(t.codigoBarras, {
      codigoBarras: t.codigoBarras, total: t.total, sucursal: '71126',
      receptorRfc: '', razonSocial: '', idDatos: null, uuid: null,
    });
  }
  let emisiones = 0;
  // Primer idDatosTicket observado en la corrida real: la secuencia sigue de ahí.
  let siguienteId = 5_155_274;

  const servidor: Server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const ruta = url.pathname;
      const metodo = req.method ?? 'GET';
      try {
        // ── Pantalla de tienda ────────────────────────────────────────────
        if (metodo === 'GET' && ruta === '/') {
          return html(res, 200, pagina('Facturación en línea — Tienda', `
            <h1>Facturación en línea</h1>
            <form method="post" action="/inicio/validaFacturaEnLinea">
              <label>Clave de tienda<input name="ClaveSimi" type="text"></label>
              <label>Código de barras del ticket<input name="codigoBarras" type="text"></label>
              <button type="submit">Continuar</button>
            </form>`));
        }

        if (metodo === 'POST' && ruta === '/inicio/validaFacturaEnLinea') {
          const cuerpo = await leerCuerpo(req);
          const sucursal = cuerpo.get('ClaveSimi') ?? '';
          return redirigir(res, `/inicio/captura?sucursal=${encodeURIComponent(sucursal)}`);
        }

        // ── Captura del código de barras ──────────────────────────────────
        if (metodo === 'GET' && ruta === '/inicio/captura') {
          const sucursal = url.searchParams.get('sucursal') ?? '';
          return html(res, 200, pagina('Datos del ticket', `
            <h1>Valida tu ticket</h1>
            <form method="post" action="/inicio/validaDatosTicketPruebas">
              <input type="hidden" name="sucursal" value="${sucursal}">
              <input type="hidden" name="idEmpresa" value="${ID_EMPRESA}">
              <label>Código de barras del ticket<input name="codigoBarras" type="text"></label>
              <button type="submit">Validar ticket</button>
            </form>`));
        }

        if (metodo === 'POST' && ruta === '/inicio/validaDatosTicketPruebas') {
          const cuerpo = await leerCuerpo(req);
          const codigo = (cuerpo.get('codigoBarras') ?? '').trim();
          const registro = porCodigo.get(codigo);
          if (!registro) {
            return redirigir(res, `/inicio/error?m=${encodeURIComponent('El ticket no existe o ya no es facturable')}`);
          }
          registro.sucursal = cuerpo.get('sucursal') ?? registro.sucursal;
          if (registro.uuid && registro.idDatos !== null) {
            // Reanudabilidad: un ticket facturado regresa a su pantalla final.
            return redirigir(res, `/inicio/ticket_en_datos_ticket/${registro.idDatos}/${registro.codigoBarras}`);
          }
          return redirigir(res, `/inicio/datos?cb=${encodeURIComponent(registro.codigoBarras)}`);
        }

        // ── Formulario fiscal ─────────────────────────────────────────────
        if (metodo === 'GET' && ruta === '/inicio/datos') {
          const registro = porCodigo.get(url.searchParams.get('cb') ?? '');
          if (!registro) return redirigir(res, `/inicio/error?m=${encodeURIComponent('Sesión de captura no válida')}`);
          return html(res, 200, pagina('Datos fiscales', `
            <h1>Datos fiscales del receptor</h1>
            <form method="post" action="/inicio/guardaDatosTicket">
              <input type="hidden" name="ticketEnCentral" value="2">
              <input type="hidden" name="sucursal" value="${registro.sucursal}">
              <input type="hidden" name="codigoBarras" value="${registro.codigoBarras}">
              <input type="hidden" name="total" value="${registro.total}">
              <input type="hidden" name="idEmpresa" value="${ID_EMPRESA}">
              <label>RFC<input name="rfc" type="text" maxlength="13"></label>
              <label>Razón social<input name="razonSocial" type="text"></label>
              <label>Código postal<input name="cp" type="text" maxlength="5"></label>
              <label>Correo<input name="correo" type="email"></label>
              ${seleccion('idRegimenFiscal', REGIMENES)}
              ${seleccion('claveCfdi', USOS)}
              ${seleccion('formaPago', FORMAS_PAGO)}
              <button type="submit">Guardar datos</button>
            </form>`));
        }

        if (metodo === 'POST' && ruta === '/inicio/guardaDatosTicket') {
          const cuerpo = await leerCuerpo(req);
          const registro = porCodigo.get(cuerpo.get('codigoBarras') ?? '');
          if (!registro) return redirigir(res, `/inicio/error?m=${encodeURIComponent('Ticket no válido')}`);
          registro.receptorRfc = cuerpo.get('rfc') ?? '';
          registro.razonSocial = cuerpo.get('razonSocial') ?? '';
          registro.idDatos = ++siguienteId;
          porId.set(registro.idDatos, registro);
          return redirigir(res, `/inicio/genera_factura_en_linea_dynamodb/${registro.idDatos}`);
        }

        if (metodo === 'GET' && ruta.startsWith('/inicio/genera_factura_en_linea_dynamodb/')) {
          const id = Number(ruta.split('/').pop());
          const registro = porId.get(id);
          if (!registro) return redirigir(res, `/inicio/error?m=${encodeURIComponent('Ticket no válido')}`);
          return redirigir(res, `/inicio/edita_factura/${id}/${registro.codigoBarras}`);
        }

        // ── Confirmación (pantalla de edición) ────────────────────────────
        if (metodo === 'GET' && ruta.startsWith('/inicio/edita_factura/')) {
          const id = Number(ruta.split('/').at(-2));
          const registro = porId.get(id);
          if (!registro) return redirigir(res, `/inicio/error?m=${encodeURIComponent('Ticket no válido')}`);
          return html(res, 200, pagina('Confirma tu factura', `
            <h1>Revisa y confirma</h1>
            <form method="post" action="/inicio/actualizaDatosTicket">
              <input type="hidden" name="idDatosTicket" value="${id}">
              <input type="hidden" name="codigoBarras" value="${registro.codigoBarras}">
              <input type="hidden" name="sucursal" value="${registro.sucursal}">
              <input type="hidden" name="total" value="${registro.total}">
              <input type="hidden" name="idEmpresa" value="${ID_EMPRESA}">
              <label>RFC<input name="rfc" type="text" value="${registro.receptorRfc}"></label>
              <label>Razón social<input name="razonSocial" type="text" value="${registro.razonSocial}"></label>
              <input type="hidden" name="cp" value="37000">
              <input type="hidden" name="correo" value="receptor@demo.mx">
              <input type="hidden" name="idRegimenFiscal" value="612">
              <input type="hidden" name="claveCfdi" value="G03">
              <input type="hidden" name="formaPago" value="01">
              <button type="submit">Confirmar y generar</button>
            </form>`));
        }

        if (metodo === 'POST' && ruta === '/inicio/actualizaDatosTicket') {
          const cuerpo = await leerCuerpo(req);
          const registro = porId.get(Number(cuerpo.get('idDatosTicket')));
          if (!registro) return redirigir(res, `/inicio/error?m=${encodeURIComponent('Ticket no válido')}`);
          if (!registro.uuid) {
            // Idempotente: la confirmación repetida del mismo idDatosTicket
            // no genera un segundo CFDI.
            registro.uuid = randomUUID();
            registro.receptorRfc = cuerpo.get('rfc') ?? registro.receptorRfc;
            emisiones += 1;
          }
          return redirigir(res, `/inicio/ticket_en_datos_ticket/${registro.idDatos}/${registro.codigoBarras}`);
        }

        // ── Pantalla final con UUID y descargas ───────────────────────────
        if (metodo === 'GET' && ruta.startsWith('/inicio/ticket_en_datos_ticket/')) {
          const id = Number(ruta.split('/').at(-2));
          const registro = porId.get(id);
          if (!registro?.uuid) return redirigir(res, `/inicio/error?m=${encodeURIComponent('Factura no encontrada')}`);
          return html(res, 200, pagina('Tu factura', `
            <div class="resultado">
              <h1>Factura generada correctamente</h1>
              <p>Folio fiscal: ${registro.uuid}</p>
              <p><a href="/inicio/descarga/${registro.uuid}/xml">Descargar XML</a></p>
              <p><a href="/inicio/descarga/${registro.uuid}/pdf">Descargar PDF</a></p>
            </div>`));
        }

        if (metodo === 'GET' && ruta.startsWith('/inicio/descarga/')) {
          const partes = ruta.split('/');
          const uuid = partes.at(-2) ?? '';
          const tipo = partes.at(-1);
          const registro = [...porCodigo.values()].find((r) => r.uuid === uuid);
          if (!registro?.uuid) return redirigir(res, `/inicio/error?m=${encodeURIComponent('Documento no encontrado')}`);
          if (tipo === 'xml') {
            res.writeHead(200, { 'content-type': 'application/xml; charset=utf-8' });
            return res.end(construirXml(registro));
          }
          res.writeHead(200, { 'content-type': 'application/pdf' });
          return res.end(PDF_DEMO);
        }

        // ── Errores y administración ─────────────────────────────────────
        if (metodo === 'GET' && ruta === '/inicio/error') {
          return html(res, 200, pagina('Error', `<div class="errorMessage">${url.searchParams.get('m') ?? 'Error'}</div>`));
        }

        if (metodo === 'GET' && ruta === '/admin/stats') {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({
            emisiones,
            foliosFacturados: [...porCodigo.values()].filter((r) => r.uuid).map((r) => r.codigoBarras),
          }));
        }

        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('no encontrado');
      } catch (error) {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end(error instanceof Error ? error.message : String(error));
      }
    })();
  });

  return new Promise((resolver) => {
    servidor.listen(puerto, '127.0.0.1', () => {
      const direccion = servidor.address();
      const escuchado = typeof direccion === 'object' && direccion ? direccion.port : puerto;
      resolver({
        url: `http://127.0.0.1:${escuchado}`,
        puerto: escuchado,
        stats(): EstadisticasSoltec {
          return {
            emisiones,
            foliosFacturados: [...porCodigo.values()].filter((r) => r.uuid).map((r) => r.codigoBarras),
          };
        },
        cerrar(): Promise<void> {
          return new Promise((listo) => servidor.close(() => listo()));
        },
      });
    });
  });
}
