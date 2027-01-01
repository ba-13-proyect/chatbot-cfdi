/**
 * CLI: worker de la cola durable.
 * Ej.: npm run worker -- --mock http://127.0.0.1:4010
 * Sale solo cuando no quedan trabajos pendientes ni en ejecución.
 */
import { abrirDb } from '../cola/db';
import { drenarCola, pendientesYEjecutando } from '../cola/worker';
import { crearRegistro } from '../conectores/registro';
import { CanalConsola } from '../canales/consola';
import 'dotenv/config';

function arg(nombre: string, defecto?: string): string | undefined {
  const i = process.argv.indexOf(`--${nombre}`);
  if (i === -1) return defecto;
  return process.argv[i + 1];
}

const db = abrirDb(arg('db') ?? 'data/plataforma.db');
const mockUrl = arg('mock') ?? process.env.MOCK_PORTAL_URL;
const staleMs = Number(arg('stale-ms') ?? 10_000);
const pollMs = Number(arg('poll-ms') ?? 250);

const deps = {
  registro: crearRegistro({ mockUrl }),
  canal: new CanalConsola(),
  log: (m: string) => console.log(`⚙️  ${m}`),
};

console.log(`⚙️  Worker iniciado (db=${arg('db') ?? 'data/plataforma.db'}, mock=${mockUrl ?? 'sin portal mock'})`);

for (;;) {
  await drenarCola(db, deps, { staleMs });
  if (pendientesYEjecutando(db) === 0) {
    console.log('⚙️  Cola vacía: no quedan trabajos pendientes ni en ejecución.');
    break;
  }
  await new Promise((r) => setTimeout(r, pollMs));
}
db.close();
