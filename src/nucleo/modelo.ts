/**
 * Modelos de dominio del núcleo transaccional (M1).
 * Base: src/types.ts de whatsapp-facturador-cfdi (donante), depurado de
 * campos del modelo SaaS propio (planes, bolsas, precios).
 */
import type { Estado } from './estados';

export interface ConceptoTicket {
  claveProdServ: string;
  cantidad: number;
  claveUnidad: string;
  descripcion: string;
  /** NETO (antes de IVA), conforme a CFDI. */
  valorUnitario: number;
  objetoImp?: '01' | '02' | '03';
}

export interface TicketRef {
  comercio: string;
  folio: string;
  estacion: string;
  /** YYYY-MM-DD */
  fecha: string;
  total: number;
  /** Desglose por línea del ticket (del OCR de la semana 1). Opcional:
   *  sin desglose, la emisión propia timbra un concepto único por el total. */
  conceptos?: ConceptoTicket[];
}

export interface Receptor {
  rfc: string;
  razonSocial: string;
  cp: string;
  regimen: string;
  usoCfdi: string;
  email: string;
}

export interface SolicitudNueva {
  /** Idempotencia nivel 1: identificador del evento del canal (§7.2). */
  eventoOrigenId: string;
  usuario?: string;
  ticket: TicketRef;
  receptor: Receptor;
  /** Cuenta de facturación usada por el conector (clave de sesión). */
  cuentaId: string;
  sucursal?: string;
}

export interface Solicitud {
  id: string;
  eventoOrigenId: string;
  usuario: string | null;
  comercio: string;
  sucursal: string | null;
  ticket: TicketRef;
  receptor: Receptor;
  cuentaId: string;
  conectorId: string | null;
  estado: Estado;
  uuid: string | null;
  emisionIntentada: boolean;
  motivoHumano: string | null;
  creadoEn: string;
  actualizadoEn: string;
}

export interface TrabajoInfo {
  id: string;
  solicitudId: string;
  conectorId: string;
  versionConector: string;
  cuentaId: string;
  estado: 'PENDIENTE' | 'EJECUTANDO' | 'COMPLETADO' | 'SUSPENDIDO' | 'FALLIDO';
  intentos: number;
  maxIntentos: number;
  ultimoError: string | null;
  creadoEn: string;
}

export type TipoDocumento = 'XML' | 'PDF';

export interface DocumentoInfo {
  solicitudId: string;
  tipo: TipoDocumento;
  uuid: string | null;
  hash: string;
  mime: string;
  tamano: number;
  recuperadoEn: string;
}

/** Descriptor del Connector Registry (§5.2 del documento de arquitectura). */
export interface ConectorDescriptor {
  id: string;
  proveedor: string;
  comercio: string;
  metodo: 'HTTP' | 'BROWSER' | 'CORREO' | 'API';
  version: string;
  camposRequeridos: string[];
  politicaSesion: 'EXCLUSIVA' | 'COMPARTIDA';
  limiteConcurrencia: number;
  habilitado: boolean;
  notas?: string;
  /** RFC del emisor esperado en el CFDI (validación documental). Opcional:
   *  se declara cuando el comercio real queda confirmado con evidencia. */
  emisorRfc?: string;
}

export interface EventoHistorial {
  id: number;
  solicitudId: string;
  estadoAnterior: Estado | null;
  estadoNuevo: Estado;
  detalle: string | null;
  creadoEn: string;
}

export interface EntregaInfo {
  solicitudId: string;
  canal: string;
  intentos: number;
  estado: 'PENDIENTE' | 'ENTREGADO';
  ultimoError: string | null;
  entregadoEn: string | null;
}
