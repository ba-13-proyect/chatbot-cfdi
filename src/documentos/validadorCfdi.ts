/**
 * Validador CFDI (Fase F, §6): una respuesta HTTP exitosa no prueba que el
 * documento sea correcto. Se valida de verdad, contra la estructura del
 * comprobante y contra los datos de la solicitud:
 *
 *  · estructura: Comprobante 4.0 con Emisor, Receptor, Conceptos y Timbre
 *    Fiscal Digital (UUID);
 *  · identidad: UUID del timbre == UUID registrado en la emisión;
 *  · partes: RFC del receptor == RFC de la solicitud; RFC del emisor
 *    presente (y == emisor esperado del conector, si el descriptor lo
 *    declara — contra el supuesto comercio real);
 *  · importes: Total del comprobante == total del ticket.
 */
import type { Solicitud } from '../nucleo/modelo';

export interface EsperadoValidacion {
  uuid: string;
  receptorRfc: string;
  total: number;
  /** RFC del emisor declarado por el descriptor del conector (opcional). */
  emisorEsperado?: string;
}

const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validarXmlCfdi(xml: Buffer, esperado: EsperadoValidacion): string[] {
  const errores: string[] = [];
  const texto = xml.toString('utf8');

  // ── Estructura mínima del comprobante ────────────────────────────────
  if (!texto.includes('<cfdi:Comprobante')) {
    return ['el XML no contiene un Comprobante CFDI'];
  }
  const version = texto.match(/Version="([\d.]+)"/)?.[1];
  if (!version) errores.push('atributo Version ausente');
  else if (!version.startsWith('4.')) errores.push(`versión de CFDI no 4.x: ${version}`);
  if (!/<cfdi:Emisor\s[^>]*?Rfc="/.test(texto)) errores.push('Emisor ausente o sin RFC');
  if (!/<cfdi:Receptor\s[^>]*?Rfc="/.test(texto)) errores.push('Receptor ausente o sin RFC');
  if (!/<cfdi:Conceptos?\s|<\/cfdi:Conceptos>/.test(texto) && !texto.includes('<cfdi:Concepto ')) {
    errores.push('Conceptos ausentes');
  }
  if (!/<tfd:TimbreFiscalDigital\s/.test(texto)) errores.push('Timbre Fiscal Digital ausente');

  // ── Identidad: UUID del timbre ───────────────────────────────────────
  const uuid = texto.match(/UUID="([^"]+)"/)?.[1];
  if (!uuid) errores.push('UUID ausente en el timbre');
  else if (!RE_UUID.test(uuid)) errores.push(`UUID con formato no válido: ${uuid}`);
  else if (uuid.toLowerCase() !== esperado.uuid.toLowerCase()) errores.push('UUID no coincide con el registrado');

  // ── Partes: receptor y emisor ────────────────────────────────────────
  const receptor = texto.match(/<cfdi:Receptor\s[^>]*?Rfc="([^"]+)"/)?.[1];
  if (!receptor) errores.push('RFC del receptor ausente en el XML');
  else if (receptor.toUpperCase() !== esperado.receptorRfc.toUpperCase()) {
    errores.push('RFC del receptor no coincide con la solicitud');
  }
  const emisor = texto.match(/<cfdi:Emisor\s[^>]*?Rfc="([^"]+)"/)?.[1];
  if (emisor && esperado.emisorEsperado && emisor.toUpperCase() !== esperado.emisorEsperado.toUpperCase()) {
    errores.push(`RFC del emisor (${emisor}) no coincide con el comercio esperado (${esperado.emisorEsperado})`);
  }

  // ── Importes ──────────────────────────────────────────────────────────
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

export interface OpcionesValidacion {
  emisorEsperado?: string;
}

export function validarDocumentosDeSolicitud(
  xml: Buffer,
  pdf: Buffer,
  s: Solicitud,
  opts: OpcionesValidacion = {},
): string[] {
  if (!s.uuid) return ['solicitud sin UUID registrado al validar documentos'];
  return [
    ...validarXmlCfdi(xml, {
      uuid: s.uuid,
      receptorRfc: s.receptor.rfc,
      total: s.ticket.total,
      emisorEsperado: opts.emisorEsperado,
    }),
    ...validarPdf(pdf),
  ];
}
