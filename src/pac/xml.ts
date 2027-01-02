/**
 * Construcción y sellado de CFDI 4.0 (Anexo 20) — adaptación del patrón de
 * finkokService.ts del donante KlientIA, con desglose MULTI-LÍNEA (los
 * conceptos llegan del OCR de la semana 1) y sin credenciales embebidas:
 * el CSD llega por entorno.
 */
import { createPrivateKey, sign as firmar, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { importesDe, type ConceptoCfdi, type SolicitudTimbrado } from './contrato';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function dinero(n: number): string {
  return n.toFixed(2);
}

function seis(n: number): string {
  return n.toFixed(6);
}

export function limpiarRazonSocial(nombre: string): string {
  return nombre
    .toUpperCase()
    .replace(/\bS\.?\s?A\.?\s?DE\s?C\.?\s?V\.?\b/g, '')
    .replace(/\bS\.?\s?DE\s?R\.?\s?L\.?\b/g, '')
    .replace(/\bS\.?\s?A\.?\s?B\.?\b/g, '')
    .replace(/\bS\.?\s?C\.?\b/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export interface CsdCargado {
  privateKey: ReturnType<typeof createPrivateKey>;
  noCertificado: string;
  certificadoB64: string;
}

export function cargarCsd(rutaCer: string, rutaKey: string, password: string): CsdCargado {
  const cerDer = readFileSync(rutaCer);
  const keyDer = readFileSync(rutaKey);
  const x509 = new X509Certificate(cerDer);
  let noCertificado = Buffer.from(x509.serialNumber, 'hex').toString('ascii');
  if (noCertificado.length !== 20) {
    noCertificado = x509.serialNumber.replace(/^0+/, '').padStart(20, '0');
  }
  return {
    privateKey: createPrivateKey({ key: keyDer, format: 'der', type: 'pkcs8', passphrase: password }),
    noCertificado,
    certificadoB64: cerDer.toString('base64'),
  };
}

/**
 * Cadena original 4.0 — secuencia del Anexo 20: datos del comprobante,
 * emisor, receptor, POR CADA CONCEPTO sus campos e impuestos (si aplica),
 * y totales de impuestos. Delimitadores ||.
 */
export function cadenaOriginal(s: SolicitudTimbrado, noCertificado: string): string {
  const { subtotal, iva, total } = importesDe(s);
  const campos: string[] = [
    '4.0',
    s.serie ?? '',
    s.folio,
    new Date().toISOString().replace(/\.\d{3}Z$/, ''),
    s.formaPago,
    noCertificado,
    dinero(subtotal),
    s.moneda,
    dinero(total),
    'I', // tipoDeComprobante
    s.exportacion,
    s.metodoPago,
    s.emisor.lugarExpedicion,
    s.emisor.rfc,
    limpiarRazonSocial(s.emisor.nombre),
    s.emisor.regimenFiscal,
    s.receptor.rfc,
    limpiarRazonSocial(s.receptor.razonSocial),
    s.receptor.cp,
    s.receptor.regimen,
    s.receptor.usoCfdi,
  ];
  for (const c of s.conceptos) {
    campos.push(
      c.claveProdServ,
      String(c.cantidad),
      c.claveUnidad,
      c.descripcion.toUpperCase(),
      seis(c.valorUnitario),
      seis(c.valorUnitario * c.cantidad),
      c.objetoImp,
    );
    if (c.objetoImp === '02') {
      campos.push(seis(c.valorUnitario * c.cantidad), '002', 'Tasa', s.tasaIva.toFixed(6), seis(c.valorUnitario * c.cantidad * s.tasaIva));
    }
  }
  if (s.conceptos.some((c) => c.objetoImp === '02')) {
    campos.push(seis(iva)); // TotalImpuestosTrasladados
  }
  return `|${campos.join('|')}|`;
}

export function sellar(cadena: string, privateKey: CsdCargado['privateKey']): string {
  return firmar('sha256', Buffer.from(cadena, 'utf8'), privateKey).toString('base64');
}

/** XML CFDI 4.0 sin timbrar (lo timbra el PAC). */
export function construirXmlSinTimbrar(s: SolicitudTimbrado, csd: CsdCargado, sello: string): string {
  const { subtotal, iva, total } = importesDe(s);
  const conceptos = s.conceptos
    .map((c: ConceptoCfdi) => {
      const traslados =
        c.objetoImp === '02'
          ? `<cfdi:Impuestos><cfdi:Traslados><cfdi:Traslado Base="${seis(c.valorUnitario * c.cantidad)}" Impuesto="002" TipoFactor="Tasa" TasaOCuota="${s.tasaIva.toFixed(6)}" Importe="${seis(c.valorUnitario * c.cantidad * s.tasaIva)}"/></cfdi:Traslados></cfdi:Impuestos>`
          : '';
      return `<cfdi:Concepto ClaveProdServ="${esc(c.claveProdServ)}" Cantidad="${c.cantidad}" ClaveUnidad="${esc(c.claveUnidad)}" Descripcion="${esc(c.descripcion.toUpperCase())}" ValorUnitario="${seis(c.valorUnitario)}" Importe="${seis(c.valorUnitario * c.cantidad)}" ObjetoImp="${c.objetoImp}">${traslados}</cfdi:Concepto>`;
    })
    .join('');
  const impuestos =
    s.conceptos.some((c) => c.objetoImp === '02')
      ? `<cfdi:Impuestos TotalImpuestosTrasladados="${dinero(iva)}"><cfdi:Traslados>${s.conceptos
          .filter((c) => c.objetoImp === '02')
          .map((c) => `<cfdi:Traslado Base="${seis(c.valorUnitario * c.cantidad)}" Impuesto="002" TipoFactor="Tasa" TasaOCuota="${s.tasaIva.toFixed(6)}" Importe="${seis(c.valorUnitario * c.cantidad * s.tasaIva)}"/>`)
          .join('')}</cfdi:Traslados></cfdi:Impuestos>`
      : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" Version="4.0"${s.serie ? ` Serie="${esc(s.serie)}"` : ''} Folio="${esc(s.folio)}" Fecha="${new Date().toISOString().replace(/\.\d{3}Z$/, '')}" FormaPago="${s.formaPago}" NoCertificado="${csd.noCertificado}" Certificado="${csd.certificadoB64}" SubTotal="${dinero(subtotal)}" Moneda="${esc(s.moneda)}" ${s.tipoCambio ? `TipoCambio="${s.tipoCambio}" ` : ''}Total="${dinero(total)}" TipoDeComprobante="I" Exportacion="${s.exportacion}" MetodoPago="${s.metodoPago}" LugarExpedicion="${esc(s.emisor.lugarExpedicion)}" Sello="${sello}">
  <cfdi:Emisor Rfc="${esc(s.emisor.rfc)}" Nombre="${esc(limpiarRazonSocial(s.emisor.nombre))}" RegimenFiscal="${esc(s.emisor.regimenFiscal)}"/>
  <cfdi:Receptor Rfc="${esc(s.receptor.rfc)}" Nombre="${esc(limpiarRazonSocial(s.receptor.razonSocial))}" DomicilioFiscalReceptor="${esc(s.receptor.cp)}" RegimenFiscalReceptor="${esc(s.receptor.regimen)}" UsoCFDI="${esc(s.receptor.usoCfdi)}"/>
  <cfdi:Conceptos>${conceptos}</cfdi:Conceptos>${impuestos}
</cfdi:Comprobante>`;
}
