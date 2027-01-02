/**
 * Avisos al administrador del sistema (§6 del documento de arquitectura).
 *
 * Dos audiencias con necesidades distintas:
 *  - el RECEPTOR recibe sus documentos por el canal de entrega (consola
 *    hoy; WhatsApp/correo en M4) — su aviso es la entrega misma;
 *  - el ADMINISTRADOR de la plataforma necesita ver lo que exige decisión
 *    humana o revisión: solicitudes AWAITING_HUMAN, fallos terminales y
 *    trabajos con reintentos agotados.
 *
 * Los avisos son durables (tabla avisos_admin) y se atienden explícitamente:
 * atender un aviso no re-emitirá nada (la reanudación segura vive en la
 * máquina de estados, no aquí).
 */
import type { DB } from '../cola/db';
import { ahora } from '../cola/db';

export type TipoAviso = 'INTERVENCION_HUMANA' | 'FALLO_TERMINAL' | 'REINTENTOS_AGOTADOS';

export interface AvisoAdmin {
  id: number;
  tipo: TipoAviso;
  solicitudId: string | null;
  mensaje: string;
  creadoEn: string;
  atendidoEn: string | null;
}

export function registrarAviso(db: DB, tipo: TipoAviso, solicitudId: string | null, mensaje: string): void {
  db.prepare(
    'INSERT INTO avisos_admin (tipo, solicitud_id, mensaje, creado_en) VALUES (?, ?, ?, ?)',
  ).run(tipo, solicitudId, mensaje, ahora());
}

export function avisosPendientes(db: DB): AvisoAdmin[] {
  const filas = db
    .prepare('SELECT * FROM avisos_admin WHERE atendido_en IS NULL ORDER BY creado_en')
    .all() as Record<string, unknown>[];
  return filas.map(mapear);
}

export function atenderAviso(db: DB, id: number): boolean {
  const r = db
    .prepare('UPDATE avisos_admin SET atendido_en = ? WHERE id = ? AND atendido_en IS NULL')
    .run(ahora(), id);
  return r.changes > 0;
}

function mapear(r: Record<string, unknown>): AvisoAdmin {
  return {
    id: r.id as number,
    tipo: r.tipo as TipoAviso,
    solicitudId: (r.solicitud_id as string) ?? null,
    mensaje: r.mensaje as string,
    creadoEn: r.creado_en as string,
    atendidoEn: (r.atendido_en as string) ?? null,
  };
}
