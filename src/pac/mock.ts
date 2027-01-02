/**
 * PAC simulado — SOLO para pruebas mock (nunca red). Genera un timbre con
 * UUID determinista y un XML que pasa el validador documental propio:
 * la maquinaria de emisión propia (estados, documentos, entrega, métricas)
 * se prueba sin cuenta PAC ni costo.
 */
import { randomUUID } from 'node:crypto';
import type { PacClient, ResultadoTimbrado, SolicitudTimbrado } from './contrato';
import { limpiarRazonSocial } from './xml';

const PDF_DEMO = Buffer.from('%PDF-1.4\n% PAC simulado — representación impresa demo\n%%EOF\n', 'latin1');

export interface PacSimulado extends PacClient {
  emisores(): number;
  documento(uuid: string): { xml: string; pdf: Buffer } | null;
}

export function crearPacSimulado(): PacSimulado {
  let emisiones = 0;
  const porUuid = new Map<string, { xml: string; pdf: Buffer }>();

  function construirXml(s: SolicitudTimbrado, uuid: string): string {
    const subtotal = s.concepto.valorUnitario * s.concepto.cantidad;
    const iva = s.concepto.objetoImp === '02' ? subtotal * s.tasaIva : 0;
    const total = subtotal + iva;
    return `<?xml version="1.0" encoding="UTF-8"?>
<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital" Version="4.0" Serie="PAC" Folio="${s.folio}" Fecha="${new Date().toISOString()}" SubTotal="${subtotal.toFixed(2)}" Moneda="${s.moneda}" Total="${total.toFixed(2)}" TipoDeComprobante="I" Exportacion="${s.exportacion}" MetodoPago="${s.metodoPago}" LugarExpedicion="${s.emisor.lugarExpedicion}">
  <cfdi:Emisor Rfc="${s.emisor.rfc}" Nombre="${limpiarRazonSocial(s.emisor.nombre)}" RegimenFiscal="${s.emisor.regimenFiscal}"/>
  <cfdi:Receptor Rfc="${s.receptor.rfc}" Nombre="${limpiarRazonSocial(s.receptor.razonSocial)}" DomicilioFiscalReceptor="${s.receptor.cp}" RegimenFiscalReceptor="${s.receptor.regimen}" UsoCFDI="${s.receptor.usoCfdi}"/>
  <cfdi:Conceptos><cfdi:Concepto ClaveProdServ="${s.concepto.claveProdServ}" Cantidad="${s.concepto.cantidad}" ClaveUnidad="${s.concepto.claveUnidad}" Descripcion="${s.concepto.descripcion.toUpperCase()}" ValorUnitario="${s.concepto.valorUnitario.toFixed(6)}" Importe="${subtotal.toFixed(6)}" ObjetoImp="${s.concepto.objetoImp}"/></cfdi:Conceptos>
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
    documento(uuid: string) {
      return porUuid.get(uuid) ?? null;
    },
  };
}
