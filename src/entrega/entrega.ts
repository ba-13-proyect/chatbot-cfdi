/**
 * Entrega con reintentos (Fase F4, §6): un fallo de mensajería nunca
 * re-factura ni repite la recuperación documental — idempotencia nivel 3.
 */
import type { DB } from '../cola/db';
import { ahora } from '../cola/db';
import { ErrorTransitorio } from '../nucleo/errores';
import type { Solicitud } from '../nucleo/modelo';
import { obtenerDocumento } from '../documentos/documentStore';
import { obtenerSolicitud } from '../nucleo/solicitudes';

export interface DocumentoEntrega {
  tipo: 'XML' | 'PDF';
  nombre: string;
  contenido: Buffer;
}

export interface CanalEntrega {
  readonly nombre: string;
  entregar(solicitud: Solicitud, documentos: DocumentoEntrega[]): Promise<void>;
}

export function intentosEntrega(db: DB, solicitudId: string): number {
  const r = db
    .prepare('SELECT intentos FROM entregas WHERE solicitud_id = ?')
    .get(solicitudId) as { intentos: number } | undefined;
  return r?.intentos ?? 0;
}

export async function entregar(db: DB, solicitudId: string, canal: CanalEntrega): Promise<void> {
  const s = obtenerSolicitud(db, solicitudId);
  if (!s || !s.uuid) throw new Error(`Solicitud inexistente o sin uuid: ${solicitudId}`);

  const xml = obtenerDocumento(db, solicitudId, 'XML');
  const pdf = obtenerDocumento(db, solicitudId, 'PDF');
  const documentos: DocumentoEntrega[] = [];
  if (xml) documentos.push({ tipo: 'XML', nombre: `factura_${s.uuid}.xml`, contenido: xml.contenido });
  if (pdf) documentos.push({ tipo: 'PDF', nombre: `factura_${s.uuid}.pdf`, contenido: pdf.contenido });
  if (documentos.length === 0) throw new Error('sin documentos recuperados; nada que entregar');

  try {
    await canal.entregar(s, documentos);
    db.prepare(
      `INSERT INTO entregas (solicitud_id, canal, intentos, estado, ultimo_error, entregado_en)
       VALUES (?, ?, 1, 'ENTREGADO', NULL, ?)
       ON CONFLICT(solicitud_id) DO UPDATE SET
         intentos = intentos + 1, estado = 'ENTREGADO', ultimo_error = NULL, entregado_en = excluded.entregado_en`
    ).run(solicitudId, canal.nombre, ahora());
  } catch (e) {
    const mensaje = e instanceof Error ? e.message : String(e);
    db.prepare(
      `INSERT INTO entregas (solicitud_id, canal, intentos, estado, ultimo_error, entregado_en)
       VALUES (?, ?, 1, 'PENDIENTE', ?, NULL)
       ON CONFLICT(solicitud_id) DO UPDATE SET
         intentos = intentos + 1, estado = 'PENDIENTE', ultimo_error = excluded.ultimo_error`
    ).run(solicitudId, canal.nombre, mensaje);
    // La entrega se reintenta como trabajo; NUNCA se re-emite (§7.2 nivel 3).
    throw new ErrorTransitorio(`ENTREGA_FALLIDA:${mensaje}`);
  }
}
