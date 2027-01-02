/**
 * CLI: bandeja del receptor — estados y pendientes de sus solicitudes.
 *
 *   npm run bandeja -- --rfc XAXX010101000     (un receptor)
 *   npm run bandeja                            (todos los receptores)
 *
 * Es la vista de producto: el receptor no ve la máquina de estados, ve
 * "facturas listas" y "pendientes" (qué falta y por qué).
 */
import { abrirDb } from '../cola/db';
import { obtenerReceptor } from '../receptores/receptores';
import { solicitudesDeReceptor } from '../receptores/receptores';
import { documentosDe } from '../documentos/documentStore';
import 'dotenv/config';

function arg(nombre: string, defecto?: string): string | undefined {
  const i = process.argv.indexOf(`--${nombre}`);
  if (i === -1) return defecto;
  return process.argv[i + 1];
}

const db = abrirDb(arg('db') ?? 'data/plataforma.db');

/** Presentación de producto: qué significa el estado para el receptor. */
function caraAlReceptor(estado: string, motivoHumano: string | null): string {
  switch (estado) {
    case 'COMPLETED': return '✅ factura lista';
    case 'AWAITING_HUMAN': return `⚠️  pendiente: requiere atención (${motivoHumano ?? 'revisión manual'})`;
    case 'FAILED_FINAL': return `❌ no se pudo facturar (${motivoHumano ?? 'cerrada'})`;
    case 'PARTIALLY_RECOVERED': return '⏳ factura emitida, descarga de documentos pendiente';
    default: return '⏳ en proceso';
  }
}

const rfc = arg('rfc');
const perfil = rfc ? obtenerReceptor(db, rfc) : null;
if (rfc && !perfil) {
  console.error(`Receptor no registrado: ${rfc}. Regístralo: npm run receptor -- --rfc ${rfc} …`);
  process.exit(1);
}

const rfcs = rfc ? [perfil!.rfc] : [...new Set((db.prepare('SELECT DISTINCT receptor_rfc AS r FROM solicitudes').all() as Array<{ r: string }>).map((x) => x.r))];

if (rfcs.length === 0) {
  console.log('Sin solicitudes todavía. Ingresa un ticket: npm run facturar -- …');
  db.close();
} else {
  for (const r of rfcs) {
    const p = obtenerReceptor(db, r);
    const solicitudes = solicitudesDeReceptor(db, r);
    console.log(`\n👤 ${r}${p ? ` — ${p.razonSocial} (${p.email})` : ' (sin perfil registrado)'}`);
    if (solicitudes.length === 0) {
      console.log('   sin solicitudes');
      continue;
    }
    for (const s of solicitudes) {
      const docs = documentosDe(db, s.id);
      const tiene = docs.map((d) => d.tipo).join('+') || 'sin documentos';
      console.log(`   ${s.creadoEn.slice(0, 16)}  ${s.comercio} folio=${s.ticket.folio} $${s.ticket.total}`);
      console.log(`      ${s.id}  ${caraAlReceptor(s.estado, s.motivoHumano)}  [${tiene}]${s.uuid ? `  uuid=${s.uuid.slice(0, 8)}…` : ''}`);
    }
  }
  db.close();
}
