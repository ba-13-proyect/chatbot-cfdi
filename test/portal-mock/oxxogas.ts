/**
 * Portal simulado con la FORMA de la página pública /imprimir de OXXO Gas
 * (facturacion.oxxogas.com): un formulario (RFC + folio + total + radios
 * xml/pdf) cuya respuesta es una DESCARGA ADJUNTA o un error visible (.alert).
 * Sin sesión ni credenciales — igual que el portal real observado en el
 * donante. Verifica la maquinaria del conector sin tocar el portal real;
 * cabecera x-portal-simulado: 1 en toda evidencia.
 */
import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';

export interface TicketOxxoGasSimulado {
  folio: string;
  total: number;
}

export interface PortalOxxoGas {
  url: string;
  stats(): { descargas: number };
  cerrar(): Promise<void>;
}

export function crearPortalOxxoGas(puerto = 0, tickets: TicketOxxoGasSimulado[] = []): Promise<PortalOxxoGas> {
  const porFolio = new Map<string, { total: number; uuid?: string }>();
  for (const t of tickets) porFolio.set(t.folio.replace(/\D/g, ''), { total: t.total });
  let descargas = 0;

  const servidor: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const cabeceras = (extra: Record<string, string> = {}) => ({ 'x-portal-simulado': '1', ...extra });

    if (url.pathname === '/imprimir') {
      res.writeHead(200, cabeceras({ 'content-type': 'text/html; charset=utf-8' }));
      return res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Facturación OXXO Gas</title></head>
<body><main>
  <h1>Facturación en línea</h1>
  <form method="get" action="/descargar">
    <label>RFC<input id="rfc" name="rfc" type="text"></label>
    <label>Folio del ticket<input id="folio" name="folio" type="text"></label>
    <label>Total<input id="total" name="total" type="text"></label>
    <label><input type="radio" id="archivo_pdf" name="archivo" value="pdf"> PDF</label>
    <label><input type="radio" id="archivo_xml" name="archivo" value="xml" checked> XML</label>
    <button type="submit" id="descargar_documento">Descargar factura</button>
  </form>
</main></body></html>`);
    }

    if (url.pathname === '/descargar') {
      const folio = (url.searchParams.get('folio') ?? '').replace(/\D/g, '');
      const total = Number(url.searchParams.get('total') ?? '0');
      const rfc = (url.searchParams.get('rfc') ?? '').toUpperCase();
      const archivo = url.searchParams.get('archivo') ?? 'xml';
      const registro = porFolio.get(folio);
      if (!registro || Math.abs(registro.total - total) > 0.011) {
        res.writeHead(200, cabeceras({ 'content-type': 'text/html; charset=utf-8' }));
        return res.end(`<!doctype html><html><body><div class="alert">No se encontró un ticket con los datos proporcionados. Verifique folio y total.</div></body></html>`);
      }
      if (!registro.uuid) registro.uuid = randomUUID();
      descargas += 1;

      if (archivo === 'pdf') {
        res.writeHead(200, cabeceras({ 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${registro.uuid}.pdf"` }));
        return res.end(Buffer.from('%PDF-1.4\n% OXXO Gas simulado — representación impresa\n%%EOF\n', 'latin1'));
      }
      // XML con el emisor real del catálogo (SGM950714DC2) para la validación
      const neto = registro.total / 1.16;
      const iva = registro.total - neto;
      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital" Version="4.0" Serie="A" Folio="${folio}" Fecha="${new Date().toISOString()}" SubTotal="${neto.toFixed(2)}" Moneda="MXN" Total="${registro.total.toFixed(2)}" TipoDeComprobante="I" Exportacion="01" MetodoPago="PUE" LugarExpedicion="37500">
  <cfdi:Emisor Rfc="SGM950714DC2" Nombre="SERVICIOS GASOLINEROS DE MEXICO" RegimenFiscal="601"/>
  <cfdi:Receptor Rfc="${rfc}" Nombre="RECEPTOR DEMO" DomicilioFiscalReceptor="37000" RegimenFiscalReceptor="612" UsoCFDI="G03"/>
  <cfdi:Conceptos><cfdi:Concepto ClaveProdServ="15121507" Cantidad="1" ClaveUnidad="LTR" Descripcion="COMBUSTIBLE" ValorUnitario="${neto.toFixed(6)}" Importe="${neto.toFixed(6)}" ObjetoImp="02"/></cfdi:Conceptos>
  <cfdi:Impuestos TotalImpuestosTrasladados="${iva.toFixed(2)}"><cfdi:Traslados><cfdi:Traslado Base="${neto.toFixed(6)}" Impuesto="002" TipoFactor="Tasa" TasaOCuota="0.160000" Importe="${iva.toFixed(6)}"/></cfdi:Traslados></cfdi:Impuestos>
  <cfdi:Complemento><tfd:TimbreFiscalDigital Version="1.1" UUID="${registro.uuid}" FechaTimbrado="${new Date().toISOString()}" RfcProvCertif="OXX000000XXX" SelloCFD="SELLO_DEMO" NoCertificadoSAT="00001000000500003416" SelloSAT="SELLO_SAT_DEMO"/></cfdi:Complemento>
</cfdi:Comprobante>`;
      res.writeHead(200, cabeceras({ 'content-type': 'application/xml', 'content-disposition': `attachment; filename="${registro.uuid}.xml"` }));
      return res.end(xml);
    }

    res.writeHead(404, cabeceras({ 'content-type': 'text/plain' }));
    res.end('no encontrado');
  });

  return new Promise((resolver) => {
    servidor.listen(puerto, '127.0.0.1', () => {
      const addr = servidor.address();
      const escuchado = typeof addr === 'object' && addr ? addr.port : puerto;
      resolver({
        url: `http://127.0.0.1:${escuchado}`,
        stats: () => ({ descargas }),
        cerrar: () => new Promise((listo) => servidor.close(() => listo())),
      });
    });
  });
}
