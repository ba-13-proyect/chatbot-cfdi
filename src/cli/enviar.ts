/**
 * CLI: canal consola — registra una solicitud de facturación.
 * Ej.: npm run enviar -- --folio T-100 --total 150 --mock http://127.0.0.1:4010
 */
import { abrirDb } from '../cola/db';
import { admitirSolicitud } from '../nucleo/orquestador';
import { crearRegistro } from '../conectores/registro';
import { CanalConsola } from '../canales/consola';
import type { Receptor, TicketRef } from '../nucleo/modelo';
import 'dotenv/config';

function arg(nombre: string, defecto?: string): string | undefined {
  const i = process.argv.indexOf(`--${nombre}`);
  if (i === -1) return defecto;
  return process.argv[i + 1];
}

const db = abrirDb(arg('db') ?? 'data/plataforma.db');
const mockUrl = arg('mock') ?? process.env.MOCK_PORTAL_URL;
const deps = { registro: crearRegistro({ mockUrl }), canal: new CanalConsola() };

const ticket: TicketRef = {
  comercio: arg('comercio') ?? 'gasomock',
  folio: arg('folio') ?? `T-${Date.now()}`,
  estacion: arg('estacion') ?? 'E0001',
  fecha: arg('fecha') ?? new Date().toISOString().slice(0, 10),
  total: Number(arg('total') ?? 150),
};

const receptor: Receptor = {
  rfc: arg('rfc') ?? process.env.RECEPTOR_RFC_DEFAULT ?? 'XAXX020202AAA',
  razonSocial: arg('razon') ?? 'RECEPTOR DEMO',
  cp: arg('cp') ?? '37000',
  regimen: arg('regimen') ?? '612',
  usoCfdi: arg('uso') ?? 'G03',
  email: arg('email') ?? process.env.RECEPTOR_EMAIL_DEFAULT ?? 'demo@ejemplo.mx',
};

const { solicitud, yaExistia } = admitirSolicitud(db, deps, {
  eventoOrigenId: arg('evento') ?? `consola_${Date.now()}`,
  ticket,
  receptor,
  cuentaId: arg('cuenta') ?? 'cuenta-1',
});

console.log(
  `${yaExistia ? '♻️  evento duplicado → ' : '🆕 '}${solicitud.id} (${solicitud.comercio}/${ticket.folio}) estado=${solicitud.estado}`
);
db.close();
