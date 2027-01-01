/**
 * Contrato de ejecución del conector (§5.3 del documento de arquitectura).
 * Base: src/connectors/types.ts (KlientIA) + estructura de src/portales/7eleven.js
 * (errores tipados, timeouts, idempotencia) del donante facturasmxv1.
 *
 * Reglas del contrato:
 *  1. Nunca decide el ciclo de vida de la solicitud: devuelve estados tipados.
 *  2. Antes de emitir, permite consultar si la operación ya fue realizada.
 *  3. Reporta el UUID apenas se conozca (Fase D4): persistir antes de descargar.
 *  4. La recuperación documental es independiente de la emisión (Fase E).
 *  5. Los errores se clasifican: transitorio / sesión / intervención / fatal.
 */
import type { ConectorDescriptor, Receptor, TicketRef } from '../nucleo/modelo';

export interface ContextoEjecucion {
  solicitudId: string;
  ticket: TicketRef;
  receptor: Receptor;
  cuentaId: string;
  log: (mensaje: string) => void;
}

/** Resultado de la verificación previa (paso D2). */
export interface ResultadoVerificacion {
  estado: 'VALIDO' | 'YA_FACTURADO' | 'NO_ENCONTRADO';
  uuid?: string;
  mensaje?: string;
}

/** Resultado de la emisión (paso D3-D5). INCIERTO = timeout tras enviar:
 *  pudo haberse emitido; NO_RECONOCIDO = respuesta no interpretable. */
export type ResultadoEmision =
  | { resultado: 'EMITIDO'; uuid: string }
  | { resultado: 'YA_FACTURADO'; uuid: string }
  | { resultado: 'INCIERTO'; detalle?: string }
  | { resultado: 'NO_RECONOCIDO'; detalle?: string };

export interface ResultadoConsulta {
  encontrado: boolean;
  uuid?: string;
}

export interface Conector {
  readonly descriptor: ConectorDescriptor;
  verificarTicket(ctx: ContextoEjecucion): Promise<ResultadoVerificacion>;
  emitir(ctx: ContextoEjecucion): Promise<ResultadoEmision>;
  consultarEmision(ctx: ContextoEjecucion): Promise<ResultadoConsulta>;
  recuperarXml(ctx: ContextoEjecucion, uuid: string): Promise<Buffer>;
  recuperarPdf(ctx: ContextoEjecucion, uuid: string): Promise<Buffer>;
}
