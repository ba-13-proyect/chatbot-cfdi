/**
 * Document Store (§4.1): cada documento se persiste con hash, tipo MIME,
 * tamaño, UUID y fecha — la evidencia mínima para auditar una recuperación
 * y reintentar solo lo pendiente sin volver a emitir.
 */
import { createHash } from 'node:crypto';
import type { DB } from '../cola/db';
import { ahora } from '../cola/db';
import type { DocumentoInfo, TipoDocumento } from '../nucleo/modelo';

const MIMES: Record<TipoDocumento, string> = {
  XML: 'application/xml',
  PDF: 'application/pdf',
};

export function guardarDocumento(db: DB, solicitudId: string, tipo: TipoDocumento, uuid: string, contenido: Buffer): DocumentoInfo {
  const hash = createHash('sha256').update(contenido).digest('hex');
  const ts = ahora();
  db.prepare(
    `INSERT OR REPLACE INTO documentos
      (solicitud_id, tipo, uuid, contenido, hash, mime, tamano, recuperado_en)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(solicitudId, tipo, uuid, contenido, hash, MIMES[tipo], contenido.byteLength, ts);
  return {
    solicitudId, tipo, uuid, hash, mime: MIMES[tipo], tamano: contenido.byteLength, recuperadoEn: ts,
  };
}

export function tieneDocumento(db: DB, solicitudId: string, tipo: TipoDocumento): boolean {
  const r = db
    .prepare('SELECT 1 AS x FROM documentos WHERE solicitud_id = ? AND tipo = ?')
    .get(solicitudId, tipo);
  return Boolean(r);
}

export function obtenerDocumento(db: DB, solicitudId: string, tipo: TipoDocumento): (DocumentoInfo & { contenido: Buffer }) | null {
  const r = db
    .prepare('SELECT * FROM documentos WHERE solicitud_id = ? AND tipo = ?')
    .get(solicitudId, tipo) as Record<string, unknown> | undefined;
  if (!r) return null;
  return {
    solicitudId: r.solicitud_id as string,
    tipo: r.tipo as TipoDocumento,
    uuid: (r.uuid as string) ?? null,
    hash: r.hash as string,
    mime: r.mime as string,
    tamano: r.tamano as number,
    recuperadoEn: r.recuperado_en as string,
    contenido: r.contenido as Buffer,
  };
}

export function documentosDe(db: DB, solicitudId: string): DocumentoInfo[] {
  const filas = db
    .prepare('SELECT * FROM documentos WHERE solicitud_id = ?')
    .all(solicitudId) as Record<string, unknown>[];
  return filas.map((r) => ({
    solicitudId: r.solicitud_id as string,
    tipo: r.tipo as TipoDocumento,
    uuid: (r.uuid as string) ?? null,
    hash: r.hash as string,
    mime: r.mime as string,
    tamano: r.tamano as number,
    recuperadoEn: r.recuperado_en as string,
  }));
}
