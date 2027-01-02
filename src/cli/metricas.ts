/**
 * CLI: métricas de cobertura del producto — la medida real de avance.
 *   npm run metricas [-- --db data/plataforma.db]
 */
import { abrirDb } from '../cola/db';
import { calcularMetricas } from '../metricas/metricas';
import { resumenCatalogo } from '../conectores/catalogo';
import { listarReceptores } from '../receptores/receptores';
import 'dotenv/config';

function arg(nombre: string, defecto?: string): string | undefined {
  const i = process.argv.indexOf(`--${nombre}`);
  return i === -1 ? defecto : process.argv[i + 1];
}

const db = abrirDb(arg('db') ?? 'data/plataforma.db');
const cat = resumenCatalogo();
const conectores = [...new Set((db.prepare('SELECT DISTINCT conector_id FROM solicitudes WHERE conector_id IS NOT NULL').all() as Array<{ conector_id: string }>).map((r) => r.conector_id))];
const m = calcularMetricas(db, conectores.length, cat.total);

console.log('\n📊 Cobertura del producto (no cantidad de pruebas)');
console.log(`   Solicitudes: ${m.solicitudes.total} — completadas ${m.solicitudes.completadas} · asistidas ${m.solicitudes.asistidas} · fallidas ${m.solicitudes.fallidas} · sin resolver ${m.solicitudes.sinResolver}`);
console.log(`   Fluye solo: ${m.solicitudes.pctFluyeSolo ?? '—'}%   Asistidas: ${m.solicitudes.pctAsistidas ?? '—'}%`);
console.log(`   Latencia (completadas): mediana ${m.latencia.medioSeg ?? '—'}s · p95 ${m.latencia.p95Seg ?? '—'}s`);
console.log(`   Pendientes humanos: ${m.pendientesHumanos} · avisos admin: ${m.avisosAdminPendientes}`);
console.log(`   Catálogo: ${cat.total} comercios candidatos · ${conectores.length} conectores usados · ${listarReceptores(db).length} receptores registrados`);
if (m.porConector.length) {
  console.log('\n   Por comercio:');
  for (const c of m.porConector) {
    console.log(`     ${c.comercio}: ${c.total} solicitudes, ${c.pctFluyeSolo ?? '—'}% fluye solo, ${c.fallidas} fallidas`);
  }
}
db.close();
