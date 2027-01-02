/**
 * PAC simulado — SOLO para pruebas mock (nunca red). Genera un timbre con
 * UUID determinista y un XML que pasa el validador documental propio:
 * la maquinaria de emisión propia (estados, documentos, entrega, métricas)
 * se prueba sin cuenta PAC ni costo.
 */
import { randomUUID } from 'node:crypto';
import type { PacClient, ResultadoTimbrado, SolicitudTimbrado } from './contrato';
import { importesDe } from './contrato';
import { limpiarRazonSocial } from './xml';

const PDF_DEMO = Buffer.from('%PDF-1.4\n% PAC simulado — representación impresa demo\n%%EOF\n', 'latin1');

export interface PacSimulado extends PacClient {
  emisores(): number;
}

export function crearPacSimulado(): PacSimulado {
  let emisiones = 0;
  const porUuid = new Map<string, { xml: string; pdf: Buffer }>();

  function construirXml(s: SolicitudTimbrado, uuid: string): string {
    const { subtotal, iva, total } = importesDe(s);
    const conceptos = s.conceptos
      .map(
        (c) =>
          `<cfdi:Concepto ClaveProdServ="${c.claveProdServ}" Cantidad="${c.cantidad}" ClaveUnidad="${c.claveUnidad}" Descripcion="${c.descripcion.toUpperCase()}" ValorUnitario="${c.valorUnitario.toFixed(6)}" Importe="${(c.valorUnitario * c.cantidad).toFixed(6)}" ObjetoImp="${c.objetoImp}"/>`,
      )
      .join('');
    const impuestos = s.conceptos.some((c) => c.objetoImp === '02')
      ? `<cfdi:Impuestos TotalImpuestosTrasladados="${iva.toFixed(2)}"><cfdi:Traslados>${s.conceptos
          .filter((c) => c.objetoImp === '02')
          .map((c) => `<cfdi:Traslado Base="${(c.valorUnitario * c.cantidad).toFixed(6)}" Impuesto="002" TipoFactor="Tasa" TasaOCuota="${s.tasaIva.toFixed(6)}" Importe="${(c.valorUnitario * c.cantidad * s.tasaIva).toFixed(6)}"/>`)
          .join('')}</cfdi:Traslados></cfdi:Impuestos>`
      : '';
    return `<?xml version="1.0" encoding="UTF-8"?>
<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital" Version="4.0" Serie="PAC" Folio="${s.folio}" Fecha="${new Date().toISOString()}" SubTotal="${subtotal.toFixed(2)}" Moneda="${s.moneda}" Total="${total.toFixed(2)}" TipoDeComprobante="I" Exportacion="${s.exportacion}" MetodoPago="${s.metodoPago}" LugarExpedicion="${s.emisor.lugarExpedicion}">
  <cfdi:Emisor Rfc="${s.emisor.rfc}" Nombre="${limpiarRazonSocial(s.emisor.nombre)}" RegimenFiscal="${s.emisor.regimenFiscal}"/>
  <cfdi:Receptor Rfc="${s.receptor.rfc}" Nombre="${limpiarRazonSocial(s.receptor.razonSocial)}" DomicilioFiscalReceptor="${s.receptor.cp}" RegimenFiscalReceptor="${s.receptor.regimen}" UsoCFDI="${s.receptor.usoCfdi}"/>
  <cfdi:Conceptos>${conceptos}</cfdi:Conceptos>${impuestos}
  <cfdi:Complemento><tfd:TimbreFiscalDigital Version="1.1" UUID="${uuid}" FechaTimbrado="${new Date().toISOString()}" RfcProvCertif="PAC888888XXX" SelloCFD="SELLO_DEMO" NoCertificadoSAT="00001000000504465028" SelloSAT="SELLO_SAT_DEMO"/></cfdi:Complemento>
</cfdi:Comprobante>`;
  }

  return {
    proveedor: 'PAC-SIMULADO',
    async timbrar(s: SolicitudTimbrado): Promise<ResultadoTimbrado> {
      emisiones += 1;
      const uuid = randomUUID();
      const xml = construirXml(s, uuid);
      porUuid.set(uuid, { xml, pdf: PDF_DEMO });
      return { uuid, xml, fechaTimbrado: new Date().toISOString(), noCertificadoSat: '00001000000504465028' };
    },
    async cancelar(uuid: string): Promise<{ cancelado: boolean; detalle?: string }> {
      return porUuid.has(uuid)
        ? { cancelado: true, detalle: 'cancelado en simulado' }
        : { cancelado: false, detalle: 'UUID no emitido por este PAC simulado' };
    },
    emisores() {
      return emisiones;
    },
    async documento(uuid: string) {
      return porUuid.get(uuid) ?? null;
    },
  };
}
