/**
 * Idempotencia nivel 2 (operación de negocio, §7.2):
 * una misma combinación comercio + ticket + receptor no puede producir más
 * de una emisión confirmada. La clave no asume que el folio sea globalmente
 * único: se acota por comercio y receptor.
 */
import type { DB } from '../cola/db';
import { ahora } from '../cola/db';

export interface ClaveEmision {
  comercio: string;
  folio: string;
  receptorRfc: string;
}

export function buscarEmision(db: DB, clave: ClaveEmision): string | null {
  const r = db
    .prepare('SELECT uuid FROM emisiones WHERE comercio = ? AND folio = ? AND receptor_rfc = ?')
    .get(clave.comercio, clave.folio, clave.receptorRfc) as { uuid: string } | undefined;
  return r?.uuid ?? null;
}

/**
 * Registra la emisión confirmada. Si ya existía una, devuelve la existente
 * y `nueva: false` — nunca se sobreescribe.
 */
export function registrarEmision(db: DB, clave: ClaveEmision, uuid: string, solicitudId: string): { uuid: string; nueva: boolean } {
  db.prepare(
    'INSERT OR IGNORE INTO emisiones (comercio, folio, receptor_rfc, uuid, solicitud_id, creado_en) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(clave.comercio, clave.folio, clave.receptorRfc, uuid, solicitudId, ahora());
  const previa = buscarEmision(db, clave)!;
  return { uuid: previa, nueva: previa === uuid };
}
