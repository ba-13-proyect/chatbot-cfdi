/**
 * Repositorio de solicitudes + máquina de estados persistida.
 * Idempotencia nivel 1 (recepción): el índice único sobre evento_origen_id
 * garantiza que un mismo evento del canal nunca cree dos solicitudes.
 */
import type { DB } from '../cola/db';
import { ahora } from '../cola/db';
import { puedeTransicionar, esTerminal } from './estados';
import type { Estado } from './estados';
import type {
  EventoHistorial, Receptor, Solicitud, SolicitudNueva, TicketRef,
} from './modelo';

function idCorto(): string {
  return Math.random().toString(36).slice(2, 8);
}

function filaASolicitud(r: Record<string, unknown>): Solicitud {
  return {
    id: r.id as string,
    eventoOrigenId: r.evento_origen_id as string,
    usuario: (r.usuario as string) ?? null,
    comercio: r.comercio as string,
    sucursal: (r.sucursal as string) ?? null,
    ticket: JSON.parse(r.ticket_json as string) as TicketRef,
    receptor: JSON.parse(r.receptor_json as string) as Receptor,
    cuentaId: r.cuenta_id as string,
    conectorId: (r.conector_id as string) ?? null,
    estado: r.estado as Estado,
    uuid: (r.uuid as string) ?? null,
    emisionIntentada: Boolean(r.emision_intentada),
    motivoHumano: (r.motivo_humano as string) ?? null,
    creadoEn: r.creado_en as string,
    actualizadoEn: r.actualizado_en as string,
  };
}

export function crearSolicitud(db: DB, nueva: SolicitudNueva): { solicitud: Solicitud; yaExistia: boolean } {
  const existente = db
    .prepare('SELECT * FROM solicitudes WHERE evento_origen_id = ?')
    .get(nueva.eventoOrigenId) as Record<string, unknown> | undefined;
  if (existente) {
    return { solicitud: filaASolicitud(existente), yaExistia: true };
  }
  const id = `sol_${Date.now()}_${idCorto()}`;
  const ts = ahora();
  db.prepare(
    `INSERT INTO solicitudes
      (id, evento_origen_id, usuario, comercio, sucursal, ticket_json, receptor_rfc,
       receptor_json, cuenta_id, estado, creado_en, actualizado_en)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'RECEIVED', ?, ?)`
  ).run(
    id, nueva.eventoOrigenId, nueva.usuario ?? null, nueva.ticket.comercio,
    nueva.sucursal ?? null, JSON.stringify(nueva.ticket), nueva.receptor.rfc,
    JSON.stringify(nueva.receptor), nueva.cuentaId, ts, ts
  );
  registrarEvento(db, id, null, 'RECEIVED', `evento ${nueva.eventoOrigenId}`);
  return { solicitud: obtenerSolicitud(db, id)!, yaExistia: false };
}

export function obtenerSolicitud(db: DB, id: string): Solicitud | null {
  const r = db.prepare('SELECT * FROM solicitudes WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return r ? filaASolicitud(r) : null;
}

/**
 * Aplica una transición validada y deja evidencia en el historial.
 * Transición al mismo estado: se registra el evento pero no se actualiza el
 * estado (reentrancia en reintentos documentales).
 */
export function aplicarEstado(db: DB, id: string, nuevo: Estado, detalle?: string): void {
  const actual = obtenerSolicitud(db, id);
  if (!actual) throw new Error(`Solicitud inexistente: ${id}`);
  if (esTerminal(actual.estado)) {
    throw new Error(`Solicitud ${id} ya es terminal (${actual.estado}); rechazo transición a ${nuevo}`);
  }
  if (actual.estado === nuevo) {
    if (nuevo === 'AWAITING_HUMAN' && detalle) {
      db.prepare('UPDATE solicitudes SET motivo_humano = ?, actualizado_en = ? WHERE id = ?')
        .run(detalle, ahora(), id);
    }
    registrarEvento(db, id, actual.estado, nuevo, detalle);
    return;
  }
  if (!puedeTransicionar(actual.estado, nuevo)) {
    throw new Error(`Transición inválida: ${actual.estado} → ${nuevo} (solicitud ${id})`);
  }
  if (nuevo === 'AWAITING_HUMAN' && detalle) {
    db.prepare('UPDATE solicitudes SET motivo_humano = ?, actualizado_en = ? WHERE id = ?')
      .run(detalle, ahora(), id);
  }
  db.prepare('UPDATE solicitudes SET estado = ?, actualizado_en = ? WHERE id = ?')
    .run(nuevo, ahora(), id);
  registrarEvento(db, id, actual.estado, nuevo, detalle);
}

export function registrarEvento(db: DB, id: string, anterior: Estado | null, nuevo: Estado, detalle?: string): void {
  db.prepare(
    'INSERT INTO eventos (solicitud_id, estado_anterior, estado_nuevo, detalle, creado_en) VALUES (?, ?, ?, ?, ?)'
  ).run(id, anterior, nuevo, detalle ?? null, ahora());
}

export function guardarUuid(db: DB, id: string, uuid: string): void {
  db.prepare('UPDATE solicitudes SET uuid = ?, actualizado_en = ? WHERE id = ?').run(uuid, ahora(), id);
}

export function registrarConector(db: DB, id: string, conectorId: string): void {
  db.prepare('UPDATE solicitudes SET conector_id = ?, actualizado_en = ? WHERE id = ?').run(conectorId, ahora(), id);
}

export function marcarEmisionIntentada(db: DB, id: string, valor: boolean): void {
  db.prepare('UPDATE solicitudes SET emision_intentada = ?, actualizado_en = ? WHERE id = ?')
    .run(valor ? 1 : 0, ahora(), id);
}

export function listarEventos(db: DB, id: string): EventoHistorial[] {
  const filas = db
    .prepare('SELECT * FROM eventos WHERE solicitud_id = ? ORDER BY id ASC')
    .all(id) as Record<string, unknown>[];
  return filas.map((r) => ({
    id: r.id as number,
    solicitudId: r.solicitud_id as string,
    estadoAnterior: (r.estado_anterior as Estado) ?? null,
    estadoNuevo: r.estado_nuevo as Estado,
    detalle: (r.detalle as string) ?? null,
    creadoEn: r.creado_en as string,
  }));
}
