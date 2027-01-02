/**
 * Construcción y sellado de CFDI 4.0 (Anexo 20) — adaptación del patrón de
 * finkokService.ts del donante KlientIA con dos correcciones:
 *  - sin credenciales ni certificados embebidos: CSD por entorno;
 *  - serie de la cadena original documentada campo por campo.
 */
import { createPrivateKey, sign as firmar, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { SolicitudTimbrado } from './contrato';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function dinero(n: number): string {
  return n.toFixed(2);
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
    // número serie con ceros a la izquierda (formato SAT de 20 dígitos)
    noCertificado = x509.serialNumber.replace(/^0+/, '').padStart(20, '0');
  }
  return {
    privateKey: createPrivateKey({ key: keyDer, format: 'der', type: 'pkcs8', passphrase: password }),
    noCertificado,
    certificadoB64: cerDer.toString('base64'),
  };
}

/** Cadena original 4.0 — secuencia del Anexo 20 (|| como delimitador). */
export function cadenaOriginal(s: SolicitudTimbrado, subtotal: string, total: string, noCertificado: string): string {
  const f = (n: number) => n.toFixed(6);
  const base = s.concepto.valorUnitario * s.concepto.cantidad;
  const iva = base * s.tasaIva;
  const c = s.concepto;
  const campos = [
    '4.0',
    s.serie ?? '',
    s.folio,
    new Date().toISOString().replace(/\.\d{3}Z$/, ''),
    s.formaPago,
    noCertificado,
    subtotal,
    s.moneda,
    total,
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
    // concepto
    c.claveProdServ,
    String(c.cantidad),
    c.claveUnidad,
    c.descripcion.toUpperCase(),
    f(c.valorUnitario),
    f(base),
    c.objetoImp,
  ];
  if (c.objetoImp === '02') {
    campos.push(f(base), '002', 'Tasa', `${s.tasaIva.toFixed(6)}`, f(iva));
  }
  campos.push(f(iva)); // TotalImpuestosTrasladados (traslados)
  return campos.join('|').replace(/^/, '|').replace(/$/, '|');
}

export function sellar(cadena: string, privateKey: CsdCargado['privateKey']): string {
  return firmar('sha256', Buffer.from(cadena, 'utf8'), privateKey).toString('base64');
}

/** XML CFDI 4.0 sin timbrar (lo timbra el PAC). */
export function construirXmlSinTimbrar(s: SolicitudTimbrado, csd: CsdCargado, sello: string, subtotal: number, total: number): string {
  const f = (n: number) => n.toFixed(6);
  const base = s.concepto.valorUnitario * s.concepto.cantidad;
  const iva = base * s.tasaIva;
  const conTraslados =
    s.concepto.objetoImp === '02'
      ? `<cfdi:Impuestos TotalImpuestosTrasladados="${dinero(iva)}"><cfdi:Traslados><cfdi:Traslado Base="${f(base)}" Impuesto="002" TipoFactor="Tasa" TasaOCuota="${s.tasaIva.toFixed(6)}" Importe="${f(iva)}"/></cfdi:Traslados></cfdi:Impuestos>`
      : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" Version="4.0"${s.serie ? ` Serie="${esc(s.serie)}"` : ''} Folio="${esc(s.folio)}" Fecha="${new Date().toISOString().replace(/\.\d{3}Z$/, '')}" FormaPago="${s.formaPago}" NoCertificado="${csd.noCertificado}" Certificado="${csd.certificadoB64}" SubTotal="${dinero(subtotal)}" Moneda="${esc(s.moneda)}" ${s.tipoCambio ? `TipoCambio="${s.tipoCambio}" ` : ''}Total="${dinero(total)}" TipoDeComprobante="I" Exportacion="${s.exportacion}" MetodoPago="${s.metodoPago}" LugarExpedicion="${esc(s.emisor.lugarExpedicion)}" Sello="${sello}">
  <cfdi:Emisor Rfc="${esc(s.emisor.rfc)}" Nombre="${esc(limpiarRazonSocial(s.emisor.nombre))}" RegimenFiscal="${esc(s.emisor.regimenFiscal)}"/>
  <cfdi:Receptor Rfc="${esc(s.receptor.rfc)}" Nombre="${esc(limpiarRazonSocial(s.receptor.razonSocial))}" DomicilioFiscalReceptor="${esc(s.receptor.cp)}" RegimenFiscalReceptor="${esc(s.receptor.regimen)}" UsoCFDI="${esc(s.receptor.usoCfdi)}"/>
  <cfdi:Conceptos><cfdi:Concepto ClaveProdServ="${esc(s.concepto.claveProdServ)}" Cantidad="${s.concepto.cantidad}" ClaveUnidad="${esc(s.concepto.claveUnidad)}" Descripcion="${esc(s.concepto.descripcion.toUpperCase())}" ValorUnitario="${f(s.concepto.valorUnitario)}" Importe="${f(base)}" ObjetoImp="${s.concepto.objetoImp}"/></cfdi:Conceptos>${conTraslados}
</cfdi:Comprobante>`;
}
