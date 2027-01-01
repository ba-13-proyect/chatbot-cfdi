/**
 * CLI: inspección de una solicitud — línea de tiempo completa de estados,
 * trabajo, documentos y entrega (evidencia transaccional).
 * Ej.: npm run estado -- --id sol_1234
 */
import { abrirDb } from '../cola/db';
import { listarEventos, obtenerSolicitud } from '../nucleo/solicitudes';
import { documentosDe } from '../documentos/documentStore';
import { trabajosDeSolicitud } from '../cola/colaDurable';
import 'dotenv/config';

function arg(nombre: string, defecto?: string): string | undefined {
  const i = process.argv.indexOf(`--${nombre}`);
  if (i === -1) return defecto;
  return process.argv[i + 1];
}

const id = arg('id');
if (!id) {
  console.error('Uso: npm run estado -- --id sol_xxx [--db data/plataforma.db]');
  process.exit(1);
}

const db = abrirDb(arg('db') ?? 'data/plataforma.db');
const s = obtenerSolicitud(db, id);
if (!s) {
  console.error(`No existe la solicitud ${id}`);
  process.exit(1);
}

console.log(`\n🧾 Solicitud ${s.id}`);
console.log(`   comercio=${s.comercio} folio=${s.ticket.folio} total=$${s.ticket.total}`);
console.log(`   receptor=${s.receptor.rfc} cuenta=${s.cuentaId}`);
console.log(`   conector=${s.conectorId} uuid=${s.uuid ?? '—'}`);
console.log(`   estado=${s.estado}${s.motivoHumano ? ` (motivo humano: ${s.motivoHumano})` : ''}`);

console.log('\n📅 Línea de tiempo:');
for (const e of listarEventos(db, id)) {
  const de = e.estadoAnterior ? `${e.estadoAnterior} → ` : '';
  console.log(`   ${e.creadoEn}  ${de}${e.estadoNuevo}${e.detalle ? `  (${e.detalle})` : ''}`);
}

const trabajos = trabajosDeSolicitud(db, id);
if (trabajos.length) {
  console.log('\n⚙️  Trabajos:');
  for (const t of trabajos) {
    console.log(`   ${t.id} ${t.estado} intentos=${t.intentos}/${t.maxIntentos} v${t.versionConector}${t.ultimoError ? ` err=${t.ultimoError}` : ''}`);
  }
}

const docs = documentosDe(db, id);
if (docs.length) {
  console.log('\n📁 Documentos:');
  for (const d of docs) {
    console.log(`   ${d.tipo} ${d.tamano}B sha256=${d.hash.slice(0, 12)}… (${d.recuperadoEn})`);
  }
}

const entrega = db.prepare('SELECT * FROM entregas WHERE solicitud_id = ?').get(id) as Record<string, unknown> | undefined;
if (entrega) {
  console.log(`\n📮 Entrega: ${entrega.estado} intentos=${entrega.intentos} canal=${entrega.canal}`);
}
db.close();
