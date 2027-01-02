/**
 * Cola durable sobre SQLite (§9.1): los trabajos viven en la base de datos,
 * no en memoria — sobreviven reinicio del proceso y caída del worker.
 * Recuperación: un trabajo EJECUTANDO cuyo heartbeat venció se considera
 * huérfano y puede ser reclamado por otro worker (claim + heartbeat).
 */
import { randomUUID } from 'node:crypto';
import type { DB } from './db';
import { ahora } from './db';
import type { TrabajoInfo } from '../nucleo/modelo';

type EstadoTrabajo = TrabajoInfo['estado'];

function filaATrabajo(r: Record<string, unknown>): TrabajoInfo {
  return {
    id: r.id as string,
    solicitudId: r.solicitud_id as string,
    conectorId: r.conector_id as string,
    versionConector: r.version_conector as string,
    cuentaId: r.cuenta_id as string,
    estado: r.estado as EstadoTrabajo,
    intentos: r.intentos as number,
    maxIntentos: r.max_intentos as number,
    ultimoError: (r.ultimo_error as string) ?? null,
    creadoEn: r.creado_en as string,
  };
}

export function encolar(db: DB, solicitudId: string, conectorId: string, version: string, cuentaId: string): string {
  const id = `trab_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const ts = ahora();
  db.prepare(
    `INSERT INTO trabajos (id, solicitud_id, conector_id, version_conector, cuenta_id, estado, creado_en, actualizado_en)
     VALUES (?, ?, ?, ?, ?, 'PENDIENTE', ?, ?)`
  ).run(id, solicitudId, conectorId, version, cuentaId, ts, ts);
  return id;
}

export interface OpcionesReclamo {
  /** Trabajos ya intentados en este drenaje (no se re-intentan en el mismo pase). */
  excluidos: string[];
  /** Cuentas con sesión ocupada (exclusividad de sesión, §8.3). */
  sesionesOcupadas: string[];
  /** Conectores en su límite de concurrencia. */
  conectoresSaturados: string[];
  /** Antigüedad de heartbeat para considerar huérfano un EJECUTANDO. */
  staleMs: number;
}

export function reclamarSiguiente(db: DB, o: OpcionesReclamo): TrabajoInfo | null {
  const corte = new Date(Date.now() - o.staleMs).toISOString();
  const candidatos = db
    .prepare(
      `SELECT * FROM trabajos
       WHERE estado = 'PENDIENTE' OR (estado = 'EJECUTANDO' AND heartbeat_en IS NOT NULL AND heartbeat_en < ?)
       ORDER BY creado_en ASC`
    )
    .all(corte) as Record<string, unknown>[];
  const elegible = candidatos.find((t) =>
    !o.excluidos.includes(t.id as string) &&
    !o.sesionesOcupadas.includes(t.cuenta_id as string) &&
    !o.conectoresSaturados.includes(t.conector_id as string)
  );
  if (!elegible) return null;
  const token = randomUUID();
  db.prepare(
    `UPDATE trabajos SET estado = 'EJECUTANDO', claim_token = ?, heartbeat_en = ?, actualizado_en = ? WHERE id = ?`
  ).run(token, ahora(), ahora(), elegible.id as string);
  return filaATrabajo({ ...elegible, estado: 'EJECUTANDO' });
}

export function latir(db: DB, trabajoId: string): void {
  db.prepare('UPDATE trabajos SET heartbeat_en = ?, actualizado_en = ? WHERE id = ?')
    .run(ahora(), ahora(), trabajoId);
}

export function completarTrabajo(db: DB, trabajoId: string): void {
  db.prepare(`UPDATE trabajos SET estado = 'COMPLETADO', claim_token = NULL, heartbeat_en = NULL, actualizado_en = ? WHERE id = ?`)
    .run(ahora(), trabajoId);
}

export function suspenderTrabajo(db: DB, trabajoId: string, motivo: string): void {
  db.prepare(`UPDATE trabajos SET estado = 'SUSPENDIDO', claim_token = NULL, heartbeat_en = NULL, ultimo_error = ?, actualizado_en = ? WHERE id = ?`)
    .run(motivo, ahora(), trabajoId);
}

/** Reintento: vuelve a PENDIENTE; si agotó intentos, el trabajo FALLA. */
export function reintentarTrabajo(db: DB, trabajoId: string, error: string): { agotado: boolean; intentos: number } {
  const t = db.prepare('SELECT intentos, max_intentos FROM trabajos WHERE id = ?').get(trabajoId) as
    | { intentos: number; max_intentos: number } | undefined;
  if (!t) return { agotado: true, intentos: 0 };
  const intentos = t.intentos + 1;
  const agotado = intentos >= t.max_intentos;
  db.prepare(
    `UPDATE trabajos SET estado = ?, intentos = ?, ultimo_error = ?, claim_token = NULL, heartbeat_en = NULL, actualizado_en = ? WHERE id = ?`
  ).run(agotado ? 'FALLIDO' : 'PENDIENTE', intentos, error, ahora(), trabajoId);
  return { agotado, intentos };
}

export function fallarTrabajo(db: DB, trabajoId: string, error: string): void {
  db.prepare(`UPDATE trabajos SET estado = 'FALLIDO', ultimo_error = ?, claim_token = NULL, heartbeat_en = NULL, actualizado_en = ? WHERE id = ?`)
    .run(error, ahora(), trabajoId);
}

/** Reanudar tras intervención humana: el trabajo vuelve a la cola. */
export function reanudarTrabajoSuspendido(db: DB, solicitudId: string): boolean {
  const r = db.prepare(
    `UPDATE trabajos SET estado = 'PENDIENTE', claim_token = NULL, heartbeat_en = NULL, actualizado_en = ? WHERE solicitud_id = ? AND estado = 'SUSPENDIDO'`
  ).run(ahora(), solicitudId);
  return r.changes > 0;
}

export function trabajosDeSolicitud(db: DB, solicitudId: string): TrabajoInfo[] {
  const filas = db.prepare('SELECT * FROM trabajos WHERE solicitud_id = ? ORDER BY creado_en ASC').all(solicitudId) as Record<string, unknown>[];
  return filas.map(filaATrabajo);
}

export function contarTrabajosEnEstado(db: DB, estados: EstadoTrabajo[]): number {
  if (estados.length === 0) return 0;
  const marcas = estados.map(() => '?').join(',');
  const r = db.prepare(`SELECT COUNT(*) AS n FROM trabajos WHERE estado IN (${marcas})`).get(...estados) as { n: number };
  return r.n;
}

/** Trabajos suspendidos (esperan decisión humana) — vista del administrador. */
export function trabajosSuspendidos(db: DB): TrabajoInfo[] {
  const filas = db.prepare("SELECT * FROM trabajos WHERE estado = 'SUSPENDIDO' ORDER BY creado_en ASC").all() as Record<string, unknown>[];
  return filas.map(filaATrabajo);
}
