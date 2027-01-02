/**
 * Catálogo de comercios candidatos — semilla importada VERBATIM del donante
 * KlientIA (src/services/connectorDiscovery.ts, 105 comercios mexicanos con
 * RFC emisor, URL de portal, patrones de detección y campos requeridos).
 *
 * Estados del ciclo de vida de un comercio en el registro:
 *   candidato → (evidencia con corrida real) → adaptador implementado →
 *   validado con ticket real → HABILITADO en producción.
 * El catálogo SOLO declara candidatos: ningún comercio se habilita por
 * estar listado. La cobertura real se mide por conector validado
 * (npm run metricas), no por tamaño de catálogo.
 *
 * Usos inmediatos:
 *  - detectarComercio(textoOCR): el OCR (semana 1) envía el texto del
 *    ticket y recibe el comercio + campos que la plataforma necesita.
 *  - entradaDeCatalogo(rfcEmisor): validar que el CFDI recibido pertenezca
 *    al comercio esperado (emisorRfc del descriptor).
 */
import catalogoJson from './catalogo-candidatos.json';

export interface EntradaCatalogo {
  nombre: string;
  zona: string;
  categoria: string;
  rfcEmisor: string;
  urlPortal: string;
  patrones: string[];
  camposRequeridos: string[];
}

export const CATALOGO_CANDIDATOS = catalogoJson as EntradaCatalogo[];

/** Busca el comercio por texto (OCR del ticket, QR o mensaje del usuario). */
export function detectarComercio(texto: string): EntradaCatalogo[] {
  const t = texto.toLowerCase();
  const normalizar = (s: string) =>
    s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const tn = normalizar(t);
  return CATALOGO_CANDIDATOS.filter((e) =>
    e.patrones.some((p) => tn.includes(normalizar(p))),
  ).sort((a, b) => b.patrones.join(' ').length - a.patrones.join(' ').length);
}

/** Entrada del catálogo por RFC emisor (validación documental). */
export function entradaPorRfc(rfc: string): EntradaCatalogo | null {
  return CATALOGO_CANDIDATOS.find((e) => e.rfcEmisor === rfc.toUpperCase()) ?? null;
}

export function resumenCatalogo(): { total: number; porCategoria: Record<string, number> } {
  const porCategoria: Record<string, number> = {};
  for (const e of CATALOGO_CANDIDATOS) porCategoria[e.categoria] = (porCategoria[e.categoria] ?? 0) + 1;
  return { total: CATALOGO_CANDIDATOS.length, porCategoria };
}
