/**
 * Métricas de cobertura del PRODUCTO — la medida real de avance:
 * qué proporción de solicitudes fluye sola de extremo a extremo, qué
 * exige humano, qué falla, por comercio/conector y con qué latencia.
 *
 * Definición de "fluye solo": llegó a COMPLETED SIN pasar por
 * AWAITING_HUMAN en ningún momento (se consulta el historial de eventos,
 * no solo el estado final: una solicitud resuelta tras intervención sigue
 * contando como asistida).
 */
import type { DB } from '../cola/db';

export interface MetricasConector {
  comercio: string;
  total: number;
  completadas: number;
  asistidas: number;
  fallidas: number;
  sinResolver: number;
  pctFluyeSolo: number | null;
}

export interface Metricas {
  generadoEn: string;
  solicitudes: {
    total: number;
    completadas: number;
    asistidas: number;
    fallidas: number;
    sinResolver: number;
    pctFluyeSolo: number | null;
    pctAsistidas: number | null;
  };
  latencia: {
    /** Segundos medios entre primer evento y COMPLETED (solo completadas). */
    medioSeg: number | null;
    p95Seg: number | null;
  };
  pendientesHumanos: number;
  avisosAdminPendientes: number;
  porConector: MetricasConector[];
  catalogo: { candidatos: number; conectoresHabilitados: number };
}

export function calcularMetricas(db: DB, conectoresHabilitados: number, candidatos: number): Metricas {
  const filas = db
    .prepare(
      `SELECT s.id, s.comercio, s.estado, s.creado_en,
              (SELECT COUNT(*) FROM eventos e
                WHERE e.solicitud_id = s.id AND e.estado_nuevo = 'AWAITING_HUMAN') AS asistida
       FROM solicitudes s`,
    )
    .all() as Array<{ id: string; comercio: string; estado: string; creado_en: string; asistida: number }>;

  const total = filas.length;
  const completadas = filas.filter((f) => f.estado === 'COMPLETED');
  const asistidas = filas.filter((f) => f.asistida > 0);
  const fallidas = filas.filter((f) => f.estado === 'FAILED_FINAL');
  const sinResolver = filas.filter((f) => !['COMPLETED', 'FAILED_FINAL', 'AWAITING_HUMAN'].includes(f.estado));

  const pct = (n: number) => (total === 0 ? null : Math.round((n / total) * 1000) / 10);

  // Latencia: creado_en del último evento COMPLETED − creado_en de la solicitud
  const latenciasSeg: number[] = [];
  for (const c of completadas) {
    const fin = db
      .prepare(
        `SELECT creado_en FROM eventos WHERE solicitud_id = ? AND estado_nuevo = 'COMPLETED'
         ORDER BY creado_en DESC LIMIT 1`,
      )
      .get(c.id) as { creado_en: string } | undefined;
    if (fin) {
      latenciasSeg.push((new Date(fin.creado_en).getTime() - new Date(c.creado_en).getTime()) / 1000);
    }
  }
  latenciasSeg.sort((a, b) => a - b);
  const medio = latenciasSeg.length ? latenciasSeg[Math.floor(latenciasSeg.length / 2)] : null;
  const p95 = latenciasSeg.length ? latenciasSeg[Math.min(latenciasSeg.length - 1, Math.floor(latenciasSeg.length * 0.95))] : null;

  // Por comercio/conector
  const porComercio = new Map<string, MetricasConector>();
  for (const f of filas) {
    const m =
      porComercio.get(f.comercio) ??
      { comercio: f.comercio, total: 0, completadas: 0, asistidas: 0, fallidas: 0, sinResolver: 0, pctFluyeSolo: null };
    m.total += 1;
    if (f.estado === 'COMPLETED') m.completadas += 1;
    if (f.asistida > 0) m.asistidas += 1;
    if (f.estado === 'FAILED_FINAL') m.fallidas += 1;
    if (!['COMPLETED', 'FAILED_FINAL', 'AWAITING_HUMAN'].includes(f.estado)) m.sinResolver += 1;
    porComercio.set(f.comercio, m);
  }
  const porConector = [...porComercio.values()].map((m) => ({
    ...m,
    pctFluyeSolo: m.total === 0 ? null : Math.round(((m.total - m.asistidas) / m.total) * 1000) / 10,
  }));

  const pendientesHumanos = filas.filter((f) => f.estado === 'AWAITING_HUMAN').length;
  const avisosAdmin = db.prepare('SELECT COUNT(*) AS n FROM avisos_admin WHERE atendido_en IS NULL').get() as { n: number };

  return {
    generadoEn: new Date().toISOString(),
    solicitudes: {
      total,
      completadas: completadas.length,
      asistidas: asistidas.length,
      fallidas: fallidas.length,
      sinResolver: sinResolver.length,
      pctFluyeSolo: pct(completadas.length - asistidas.length),
      pctAsistidas: pct(asistidas.length),
    },
    latencia: {
      medioSeg: medio === null ? null : Math.round(medio * 10) / 10,
      p95Seg: p95 === null ? null : Math.round(p95 * 10) / 10,
    },
    pendientesHumanos,
    avisosAdminPendientes: avisosAdmin.n,
    porConector,
    catalogo: { candidatos, conectoresHabilitados },
  };
}
