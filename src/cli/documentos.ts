/**
 * CLI: documentos XML/PDF del receptor — listado y exportación organizada.
 *
 *   npm run documentos -- --rfc XAXX010101000              (listado)
 *   npm run documentos -- --rfc XAXX010101000 --salida facturacion/
 *
 * Exporta a  <salida>/<RFC>/<fecha>-<folio>-<uuid>.xml|.pdf  — organizados
 * por receptor, con el UUID en el nombre para localizar el timbre.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { abrirDb } from '../cola/db';
import { obtenerReceptor, solicitudesDeReceptor } from '../receptores/receptores';
import { documentosDe, obtenerDocumento } from '../documentos/documentStore';
import 'dotenv/config';

function arg(nombre: string, defecto?: string): string | undefined {
  const i = process.argv.indexOf(`--${nombre}`);
  if (i === -1) return defecto;
  return process.argv[i + 1];
}

const rfc = arg('rfc');
if (!rfc) {
  console.error('Uso: npm run documentos -- --rfc <RFC> [--salida <carpeta>]');
  process.exit(1);
}

const db = abrirDb(arg('db') ?? 'data/plataforma.db');
const perfil = obtenerReceptor(db, rfc);
if (!perfil) {
  console.error(`Receptor no registrado: ${rfc}`);
  process.exit(1);
}

const solicitudes = solicitudesDeReceptor(db, perfil.rfc);
const salida = arg('salida');
let exportados = 0;

for (const s of solicitudes) {
  const docs = documentosDe(db, s.id);
  if (docs.length === 0) continue;
  console.log(`\n🧾 ${s.comercio} folio=${s.ticket.folio} $${s.ticket.total} (${s.id})`);
  for (const info of docs) {
    const doc = obtenerDocumento(db, s.id, info.tipo)!;
    console.log(`   ${info.tipo}  ${info.tamano}B  sha256=${info.hash.slice(0, 12)}…  uuid=${info.uuid?.slice(0, 8)}…`);
    if (salida && s.uuid) {
      const dir = join(salida, perfil.rfc);
      mkdirSync(dir, { recursive: true });
      const base = `${s.creadoEn.slice(0, 10)}_${s.ticket.folio}_${s.uuid}`;
      const ruta = join(dir, `${base}.${info.tipo.toLowerCase()}`);
      writeFileSync(ruta, doc.contenido);
      exportados += 1;
    }
  }
}

if (salida) {
  console.log(`\n📁 ${exportados} documento(s) exportados a ${salida}/${perfil.rfc}/`);
}
db.close();
