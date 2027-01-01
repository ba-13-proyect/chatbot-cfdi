/**
 * Validador CFDI (Fase F, §6): una respuesta HTTP exitosa no prueba que el
 * documento sea correcto. Se valida estructura mínima del XML, UUID, RFC del
 * receptor y total contra los datos de la solicitud.
 */
import type { Solicitud } from '../nucleo/modelo';

export interface EsperadoValidacion {
  uuid: string;
  receptorRfc: string;
  total: number;
}

export function validarXmlCfdi(xml: Buffer, esperado: EsperadoValidacion): string[] {
  const errores: string[] = [];
  const texto = xml.toString('utf8');

  if (!texto.includes('<cfdi:Comprobante')) {
    errores.push('el XML no contiene un Comprobante CFDI');
    return errores;
  }
  const uuid = texto.match(/UUID="([0-9a-fA-F-]{36})"/)?.[1];
  if (!uuid) errores.push('UUID ausente en el timbre');
  else if (uuid.toLowerCase() !== esperado.uuid.toLowerCase()) errores.push('UUID no coincide con el registrado');

  const receptor = texto.match(/<cfdi:Receptor\s[^>]*?Rfc="([^"]+)"/)?.[1];
  if (!receptor) errores.push('RFC del receptor ausente en el XML');
  else if (receptor.toUpperCase() !== esperado.receptorRfc.toUpperCase()) errores.push('RFC del receptor no coincide con la solicitud');

  const total = texto.match(/\bTotal="([\d.]+)"/)?.[1];
  if (total === undefined) errores.push('atributo Total ausente');
  else if (Math.abs(Number(total) - esperado.total) > 0.011) {
    errores.push(`Total del XML (${total}) no coincide con el ticket (${esperado.total})`);
  }
  return errores;
}

export function validarPdf(pdf: Buffer): string[] {
  if (pdf.subarray(0, 4).toString('latin1') !== '%PDF') return ['el archivo no es un PDF legible'];
  return [];
}

export function validarDocumentosDeSolicitud(xml: Buffer, pdf: Buffer, s: Solicitud): string[] {
  return [
    ...validarXmlCfdi(xml, { uuid: s.uuid!, receptorRfc: s.receptor.rfc, total: s.ticket.total }),
    ...validarPdf(pdf),
  ];
}
