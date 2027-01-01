/**
 * Máquina de estados transaccional (§7 del documento de arquitectura).
 *
 * Cada solicitud avanza por estados validados: una transición no declarada
 * es un bug y se rechaza en tiempo de ejecución. Los estados terminales son
 * COMPLETED y FAILED_FINAL; AWAITING_HUMAN es el punto de reanudación tras
 * intervención autorizada (nunca reinicia la operación desde cero).
 */

export const ESTADOS = [
  'RECEIVED',
  'IDENTIFYING_MERCHANT',
  'RESOLVING_CONNECTOR',
  'READY',
  'QUEUED',
  'RUNNING',
  'CHECKING_EXISTING_INVOICE',
  'ISSUING',
  'ISSUE_CONFIRMED',
  'ISSUE_UNKNOWN',
  'RETRIEVING_XML',
  'RETRIEVING_PDF',
  'VALIDATING',
  'PARTIALLY_RECOVERED',
  'AWAITING_HUMAN',
  'DELIVERING',
  'COMPLETED',
  'FAILED_FINAL',
] as const;

export type Estado = (typeof ESTADOS)[number];

export const TERMINALES: readonly Estado[] = ['COMPLETED', 'FAILED_FINAL'];

/** Transiciones permitidas. CHECKING desde ISSUING/ISSUE_UNKNOWN cubre la
 *  reanudación segura: antes de reintentar una emisión incierta se consulta
 *  el estado en el portal (§7.1, caso 1). */
export const TRANSICIONES: Record<Estado, Estado[]> = {
  RECEIVED: ['IDENTIFYING_MERCHANT', 'AWAITING_HUMAN', 'FAILED_FINAL'],
  IDENTIFYING_MERCHANT: ['RESOLVING_CONNECTOR', 'AWAITING_HUMAN', 'FAILED_FINAL'],
  RESOLVING_CONNECTOR: ['READY', 'AWAITING_HUMAN', 'FAILED_FINAL'],
  READY: ['QUEUED', 'AWAITING_HUMAN', 'FAILED_FINAL'],
  QUEUED: ['RUNNING', 'FAILED_FINAL'],
  RUNNING: ['CHECKING_EXISTING_INVOICE', 'AWAITING_HUMAN', 'FAILED_FINAL'],
  CHECKING_EXISTING_INVOICE: [
    'ISSUING', 'ISSUE_CONFIRMED', 'COMPLETED', 'AWAITING_HUMAN', 'FAILED_FINAL',
  ],
  ISSUING: [
    'ISSUE_CONFIRMED', 'ISSUE_UNKNOWN', 'CHECKING_EXISTING_INVOICE',
    'AWAITING_HUMAN', 'FAILED_FINAL',
  ],
  ISSUE_UNKNOWN: [
    'ISSUE_CONFIRMED', 'CHECKING_EXISTING_INVOICE', 'AWAITING_HUMAN', 'FAILED_FINAL',
  ],
  ISSUE_CONFIRMED: [
    'RETRIEVING_XML', 'RETRIEVING_PDF', 'VALIDATING',
    'PARTIALLY_RECOVERED', 'AWAITING_HUMAN', 'FAILED_FINAL',
  ],
  RETRIEVING_XML: [
    'RETRIEVING_PDF', 'VALIDATING', 'PARTIALLY_RECOVERED',
    'AWAITING_HUMAN', 'FAILED_FINAL',
  ],
  RETRIEVING_PDF: [
    'VALIDATING', 'PARTIALLY_RECOVERED', 'AWAITING_HUMAN', 'FAILED_FINAL',
  ],
  PARTIALLY_RECOVERED: [
    'RETRIEVING_XML', 'RETRIEVING_PDF', 'VALIDATING', 'AWAITING_HUMAN', 'FAILED_FINAL',
  ],
  VALIDATING: ['DELIVERING', 'PARTIALLY_RECOVERED', 'AWAITING_HUMAN', 'FAILED_FINAL'],
  DELIVERING: ['COMPLETED', 'AWAITING_HUMAN', 'FAILED_FINAL'],
  AWAITING_HUMAN: [
    'RUNNING', 'RETRIEVING_XML', 'RETRIEVING_PDF', 'VALIDATING',
    'DELIVERING', 'FAILED_FINAL',
  ],
  COMPLETED: [],
  FAILED_FINAL: [],
};

export function esTerminal(estado: Estado): boolean {
  return TERMINALES.includes(estado);
}

export function puedeTransicionar(de: Estado, a: Estado): boolean {
  const permitidas = TRANSICIONES[de];
  if (!permitidas) return false;
  return permitidas.includes(a);
}
