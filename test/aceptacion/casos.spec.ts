/**
 * Suite de aceptación M1 — los 15 casos obligatorios de §11.1 del documento
 * de arquitectura. Cada caso usa un portal mock y una base de datos limpios.
 *
 * Criterio de aprobación: no basta con que el caso normal funcione; debe
 * demostrarse que los fallos no provocan pérdida de trabajos, facturas
 * duplicadas ni entregas incorrectas.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, type ChildProcess } from 'node:child_process';
import { abrirDb, type DB } from '../../src/cola/db';
import { admitirSolicitud, type Deps } from '../../src/nucleo/orquestador';
import { drenarCola } from '../../src/cola/worker';
import { crearRegistro } from '../../src/conectores/registro';
import { CanalConsola } from '../../src/canales/consola';
import { listarEventos, obtenerSolicitud } from '../../src/nucleo/solicitudes';
import { documentosDe, obtenerDocumento } from '../../src/documentos/documentStore';
import { trabajosDeSolicitud } from '../../src/cola/colaDurable';
import { reanudarTrabajoSuspendido } from '../../src/cola/colaDurable';
import { validarXmlCfdi } from '../../src/documentos/validadorCfdi';
import { crearPortalMock, type PortalMock } from '../portal-mock/servidor';
import type { Solicitud, SolicitudNueva } from '../../src/nucleo/modelo';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '../..');

const RECEPTOR = {
  rfc: 'XAXX020202AAA',
  razonSocial: 'RECEPTOR DEMO',
  cp: '37000',
  regimen: '612',
  usoCfdi: 'G03',
  email: 'demo@ejemplo.mx',
};

interface Escenario {
  db: DB;
  rutaDb: string;
  mock: PortalMock;
  deps: Deps;
  canal: CanalConsola;
  cerrar(): Promise<void>;
}

async function escenario(opts: { versionMock?: string } = {}): Promise<Escenario> {
  const mock = await crearPortalMock(0);
  const dir = mkdtempSync(join(tmpdir(), 'm1-casos-'));
  const rutaDb = join(dir, 'casos.db');
  const db = abrirDb(rutaDb);
  const canal = new CanalConsola();
  const deps: Deps = {
    registro: crearRegistro({ mockUrl: mock.url, versionMock: opts.versionMock }),
    canal,
    log: () => undefined,
  };
  return {
    db, rutaDb, mock, deps, canal,
    async cerrar() {
      db.close();
      await mock.cerrar();
    },
  };
}

function ticketNuevo(folio: string, total = 150, cuenta = 'cuenta-1'): SolicitudNueva {
  return {
    eventoOrigenId: `evento-${folio}-${Math.random().toString(36).slice(2, 7)}`,
    ticket: { comercio: 'gasomock', folio, estacion: 'E0001', fecha: '2026-12-31', total },
    receptor: RECEPTOR,
    cuentaId: cuenta,
  };
}

function enviar(e: Escenario, datos: SolicitudNueva): Solicitud {
  return admitirSolicitud(e.db, e.deps, datos).solicitud;
}

function estados(e: Escenario, id: string): string[] {
  return listarEventos(e.db, id).map((ev) => ev.estadoNuevo);
}

function dormir(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function esperar(cond: () => boolean, ms = 8000, paso = 50): Promise<void> {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    if (cond()) return;
    await dormir(paso);
  }
  throw new Error('tiempo de espera agotado');
}

// ────────────────────────────────────────────────────────────────────────────

test('caso 1: ticket válido genera CFDI y recupera XML/PDF', async (t) => {
  const e = await escenario();
  t.after(() => e.cerrar());
  const s = enviar(e, ticketNuevo('T-100'));
  await drenarCola(e.db, e.deps);

  const final = obtenerSolicitud(e.db, s.id)!;
  assert.equal(final.estado, 'COMPLETED');
  assert.ok(final.uuid);

  const xml = obtenerDocumento(e.db, s.id, 'XML')!;
  const pdf = obtenerDocumento(e.db, s.id, 'PDF')!;
  assert.ok(xml.contenido.toString().includes('cfdi:Comprobante'));
  assert.equal(pdf.contenido.subarray(0, 4).toString(), '%PDF');
  assert.equal(xml.hash.length, 64);
  assert.equal(xml.mime, 'application/xml');

  assert.deepEqual(estados(e, s.id), [
    'RECEIVED', 'IDENTIFYING_MERCHANT', 'RESOLVING_CONNECTOR', 'READY', 'QUEUED',
    'RUNNING', 'CHECKING_EXISTING_INVOICE', 'ISSUING', 'ISSUE_CONFIRMED',
    'RETRIEVING_XML', 'RETRIEVING_PDF', 'VALIDATING', 'DELIVERING', 'COMPLETED',
  ]);

  const entrega = e.db.prepare('SELECT * FROM entregas WHERE solicitud_id = ?').get(s.id) as Record<string, unknown>;
  assert.equal(entrega.estado, 'ENTREGADO');

  // Validador: detecta manipulación del XML (total alterado).
  const alterado = Buffer.from(
    xml.contenido.toString().replace(/\bTotal="[\d.]+"/, 'Total="999.00"')
  );
  assert.ok(validarXmlCfdi(alterado, { uuid: final.uuid!, receptorRfc: RECEPTOR.rfc, total: 150 }).length > 0);
  assert.deepEqual(validarXmlCfdi(xml.contenido, { uuid: final.uuid!, receptorRfc: RECEPTOR.rfc, total: 150 }), []);
});

test('caso 2: ticket ya facturado no genera segunda emisión', async (t) => {
  const e = await escenario();
  t.after(() => e.cerrar());
  const primera = enviar(e, ticketNuevo('T-200'));
  await drenarCola(e.db, e.deps);

  // Distinto evento de canal, mismo ticket+receptor: idempotencia de negocio.
  const segunda = enviar(e, { ...ticketNuevo('T-200'), eventoOrigenId: 'evento-otro-canal' });
  await drenarCola(e.db, e.deps);

  assert.equal(obtenerSolicitud(e.db, primera.id)!.estado, 'COMPLETED');
  assert.equal(obtenerSolicitud(e.db, segunda.id)!.estado, 'COMPLETED');
  assert.equal(obtenerSolicitud(e.db, segunda.id)!.uuid, obtenerSolicitud(e.db, primera.id)!.uuid);
  assert.equal(e.mock.stats().emisiones, 1, 'el portal solo emitió una vez');
});

test('caso 3: ticket inválido cierra como FAILED_FINAL sin emitir', async (t) => {
  const e = await escenario();
  t.after(() => e.cerrar());
  const s = enviar(e, ticketNuevo('NOEXISTE'));
  await drenarCola(e.db, e.deps);

  const final = obtenerSolicitud(e.db, s.id)!;
  assert.equal(final.estado, 'FAILED_FINAL');
  assert.ok(estados(e, s.id).includes('FAILED_FINAL'));
  assert.equal(documentosDe(e.db, s.id).length, 0);
  assert.equal(e.mock.stats().emisiones, 0);
  const trabajo = trabajosDeSolicitud(e.db, s.id)[0];
  assert.equal(trabajo.estado, 'FALLIDO');
});

test('caso 4: sesión caducada deriva a intervención humana y se reanuda', async (t) => {
  const e = await escenario();
  t.after(() => e.cerrar());
  e.mock.setModo('sesion_expirada');
  const s = enviar(e, ticketNuevo('T-400'));
  await drenarCola(e.db, e.deps);

  let final = obtenerSolicitud(e.db, s.id)!;
  assert.equal(final.estado, 'AWAITING_HUMAN');
  assert.equal(final.motivoHumano, 'SESION_EXPIRADA');
  assert.equal(trabajosDeSolicitud(e.db, s.id)[0].estado, 'SUSPENDIDO');
  assert.equal(e.mock.stats().emisiones, 0);

  // Intervención humana resuelta (sesión renovada): el trabajo se reanuda
  // desde el estado correcto, sin reiniciar la solicitud.
  e.mock.setModo('normal');
  assert.ok(reanudarTrabajoSuspendido(e.db, s.id));
  await drenarCola(e.db, e.deps);
  final = obtenerSolicitud(e.db, s.id)!;
  assert.equal(final.estado, 'COMPLETED');
  assert.equal(e.mock.stats().emisiones, 1);
});

test('caso 5: portal no disponible queda pendiente y luego completa', async (t) => {
  const e = await escenario();
  t.after(() => e.cerrar());
  e.mock.setModo('portal_caido');
  const s = enviar(e, ticketNuevo('T-500'));
  await drenarCola(e.db, e.deps);

  const trabajo = trabajosDeSolicitud(e.db, s.id)[0];
  assert.equal(trabajo.estado, 'PENDIENTE');
  assert.equal(trabajo.intentos, 1);
  assert.notEqual(obtenerSolicitud(e.db, s.id)!.estado, 'FAILED_FINAL');

  e.mock.setModo('normal');
  await drenarCola(e.db, e.deps);
  assert.equal(obtenerSolicitud(e.db, s.id)!.estado, 'COMPLETED');
  assert.equal(e.mock.stats().emisiones, 1);
});

test('caso 6: timeout tras emisión → ISSUE_UNKNOWN, consulta y confirmación sin re-emitir', { timeout: 25000 }, async (t) => {
  const e = await escenario();
  t.after(() => e.cerrar());
  e.mock.setModo('emision_lenta');
  const s = enviar(e, ticketNuevo('T-600'));
  await drenarCola(e.db, e.deps);

  // El conector hizo timeout a los 1.2 s; la consulta inmediata no encontró
  // la emisión (el portal responde a los 3 s) → intervención humana.
  assert.equal(obtenerSolicitud(e.db, s.id)!.estado, 'AWAITING_HUMAN');
  assert.ok(estados(e, s.id).includes('ISSUE_UNKNOWN'));

  // El portal SÍ emitió a los 3 s (el timeout fue del cliente).
  await esperar(() => e.mock.stats().emisiones >= 1);
  const uuidReal = e.mock.stats().porFolio['T-600'];

  // Reanudación: consulta al portal (nunca re-emisión a ciegas).
  assert.ok(reanudarTrabajoSuspendido(e.db, s.id));
  await drenarCola(e.db, e.deps);

  const final = obtenerSolicitud(e.db, s.id)!;
  assert.equal(final.estado, 'COMPLETED');
  assert.equal(final.uuid, uuidReal);
  assert.equal(e.mock.stats().emisiones, 1, 'nunca se emitió dos veces');
});

test('caso 7: XML no disponible temporalmente → PARTIALLY_RECOVERED y reintento solo del XML', async (t) => {
  const e = await escenario();
  t.after(() => e.cerrar());
  e.mock.setModo('xml_caido');
  const s = enviar(e, ticketNuevo('T-700'));
  await drenarCola(e.db, e.deps);

  assert.equal(obtenerSolicitud(e.db, s.id)!.estado, 'PARTIALLY_RECOVERED');
  assert.ok(obtenerDocumento(e.db, s.id, 'PDF'), 'el PDF sí se recuperó');
  assert.equal(obtenerDocumento(e.db, s.id, 'XML'), null);
  assert.equal(e.mock.stats().emisiones, 1);

  e.mock.setModo('normal');
  await drenarCola(e.db, e.deps);
  assert.equal(obtenerSolicitud(e.db, s.id)!.estado, 'COMPLETED');
  assert.ok(obtenerDocumento(e.db, s.id, 'XML'));
  assert.equal(e.mock.stats().emisiones, 1, 'no se volvió a emitir por el XML');
});

test('caso 8: PDF no disponible temporalmente → PARTIALLY_RECOVERED y reintento solo del PDF', async (t) => {
  const e = await escenario();
  t.after(() => e.cerrar());
  e.mock.setModo('pdf_caido');
  const s = enviar(e, ticketNuevo('T-800'));
  await drenarCola(e.db, e.deps);

  assert.equal(obtenerSolicitud(e.db, s.id)!.estado, 'PARTIALLY_RECOVERED');
  assert.ok(obtenerDocumento(e.db, s.id, 'XML'));
  assert.equal(obtenerDocumento(e.db, s.id, 'PDF'), null);

  e.mock.setModo('normal');
  await drenarCola(e.db, e.deps);
  assert.equal(obtenerSolicitud(e.db, s.id)!.estado, 'COMPLETED');
  assert.ok(obtenerDocumento(e.db, s.id, 'PDF'));
  assert.equal(e.mock.stats().emisiones, 1);
});

test('caso 9: kill -9 al worker durante la emisión → se reanuda sin duplicar', { timeout: 40000 }, async (t) => {
  const e = await escenario();
  t.after(() => e.cerrar());
  e.mock.setModo('emision_lenta');
  const s = enviar(e, ticketNuevo('T-900'));

  // Worker en proceso aparte, con heartbeat corto (800 ms).
  const hijo: ChildProcess = spawn(
    process.execPath,
    ['--import', 'tsx', 'src/cli/worker.ts', '--db', e.rutaDb, '--mock', e.mock.url, '--stale-ms', '800', '--poll-ms', '20'],
    { cwd: RAIZ, stdio: 'ignore' }
  );
  t.after(() => { if (hijo.exitCode === null) hijo.kill('SIGKILL'); });

  // Esperar a que la solicitud de emisión llegue al portal (en curso).
  await esperar(() => e.mock.stats().activos >= 1, 10000);

  // kill -9: el worker muere con la emisión en vuelo.
  hijo.kill('SIGKILL');
  await esperar(() => hijo.exitCode !== null || hijo.signalCode !== null, 5000);

  // El portal completa la emisión en curso pese a la muerte del cliente.
  await esperar(() => e.mock.stats().emisiones >= 1, 10000);
  const uuidReal = e.mock.stats().porFolio['T-900'];

  // El heartbeat quedó congelado: un nuevo worker reclama el huérfano y
  // reanuda consultando (nunca re-emitiendo).
  await dormir(1000);
  await drenarCola(e.db, e.deps, { staleMs: 800 });

  const final = obtenerSolicitud(e.db, s.id)!;
  assert.equal(final.estado, 'COMPLETED');
  assert.equal(final.uuid, uuidReal);
  assert.equal(e.mock.stats().emisiones, 1, 'una sola emisión real pese al kill -9');
  assert.ok(obtenerDocumento(e.db, s.id, 'XML'));
  assert.ok(obtenerDocumento(e.db, s.id, 'PDF'));
});

test('caso 10: reinicio del servicio con trabajos pendientes', async (t) => {
  const e = await escenario();
  t.after(() => e.cerrar());
  const ids = [enviar(e, ticketNuevo('T-1000')), enviar(e, ticketNuevo('T-1001')), enviar(e, ticketNuevo('T-1002'))];
  // Sin drenar: los tres trabajos están PENDIENTE (como tras una caída).
  assert.equal(trabajosDeSolicitud(e.db, ids[0].id)[0].estado, 'PENDIENTE');

  // "Reinicio": nuevo proceso de worker (aquí, nuevo drenaje) los toma todos.
  await drenarCola(e.db, e.deps);
  for (const s of ids) {
    assert.equal(obtenerSolicitud(e.db, s.id)!.estado, 'COMPLETED');
  }
  assert.equal(e.mock.stats().emisiones, 3);
});

test('caso 11: recepción duplicada del mismo evento no crea segunda solicitud', async (t) => {
  const e = await escenario();
  t.after(() => e.cerrar());
  const datos = { ...ticketNuevo('T-1100'), eventoOrigenId: 'evento-canonical-1' };
  const primera = enviar(e, datos);
  const duplicada = enviar(e, datos);

  assert.equal(duplicada.id, primera.id, 'mismo evento → misma solicitud');
  assert.equal(trabajosDeSolicitud(e.db, primera.id).length, 1, 'un solo trabajo');
  await drenarCola(e.db, e.deps);
  assert.equal(obtenerSolicitud(e.db, primera.id)!.estado, 'COMPLETED');
  assert.equal(e.mock.stats().emisiones, 1);
});

test('caso 12: exclusividad de sesión — misma cuenta serializada, cuentas distintas en paralelo', async (t) => {
  const e = await escenario();
  t.after(() => e.cerrar());

  // Misma cuenta de facturación: la sesión es exclusiva (una a la vez).
  enviar(e, { ...ticketNuevo('T-1200'), cuentaId: 'cuenta-compartida' });
  enviar(e, { ...ticketNuevo('T-1201'), cuentaId: 'cuenta-compartida' });
  await drenarCola(e.db, e.deps);
  assert.equal(e.mock.stats().maxConcurrentes, 1, 'misma sesión → nunca concurrentes');
  assert.equal(e.mock.stats().emisiones, 2);

  // Cuentas distintas: el scheduler permite paralelismo (cuota global 4).
  e.mock.reset();
  enviar(e, { ...ticketNuevo('T-1202'), cuentaId: 'cuenta-a' });
  enviar(e, { ...ticketNuevo('T-1203'), cuentaId: 'cuenta-b' });
  await drenarCola(e.db, e.deps);
  assert.equal(e.mock.stats().maxConcurrentes, 2, 'cuentas distintas → en paralelo');
});

test('caso 13: respuesta no reconocida del portal → resultado incierto, sin emisión ciega', async (t) => {
  const e = await escenario();
  t.after(() => e.cerrar());
  e.mock.setModo('respuesta_rara');
  const s = enviar(e, ticketNuevo('T-1300'));
  await drenarCola(e.db, e.deps);

  assert.equal(obtenerSolicitud(e.db, s.id)!.estado, 'AWAITING_HUMAN');
  assert.equal(obtenerSolicitud(e.db, s.id)!.motivoHumano, 'EMISION_INCIERTA');
  assert.equal(e.mock.stats().emisiones, 0, 'nada confirmado: no se asume emisión');
});

test('caso 14: entrega fallida con documentos ya recuperados no re-factura', async (t) => {
  const e = await escenario();
  t.after(() => e.cerrar());
  e.canal.programarFallos(1); // primera entrega falla
  const s = enviar(e, ticketNuevo('T-1400'));
  await drenarCola(e.db, e.deps);

  let final = obtenerSolicitud(e.db, s.id)!;
  assert.equal(final.estado, 'DELIVERING', 'quedó esperando reintentar la entrega');
  const uuid = final.uuid!;
  assert.ok(obtenerDocumento(e.db, s.id, 'XML'));
  assert.ok(obtenerDocumento(e.db, s.id, 'PDF'));
  assert.equal(trabajosDeSolicitud(e.db, s.id)[0].estado, 'PENDIENTE');

  // El reintento de entrega NO repite emisión ni recuperación documental.
  await drenarCola(e.db, e.deps);
  final = obtenerSolicitud(e.db, s.id)!;
  assert.equal(final.estado, 'COMPLETED');
  assert.equal(final.uuid, uuid);
  assert.equal(e.mock.stats().emisiones, 1);

  const entrega = e.db.prepare('SELECT * FROM entregas WHERE solicitud_id = ?').get(s.id) as Record<string, unknown>;
  assert.equal(entrega.intentos, 2, 'dos intentos de entrega');
});

test('caso 15: versionado del conector registrado por ejecución', async (t) => {
  const e1 = await escenario();
  t.after(() => e1.cerrar());
  const s1 = enviar(e1, ticketNuevo('T-1500'));
  await drenarCola(e1.db, e1.deps);
  assert.equal(obtenerSolicitud(e1.db, s1.id)!.estado, 'COMPLETED');
  assert.equal(trabajosDeSolicitud(e1.db, s1.id)[0].versionConector, '1.0.0');

  // Se despliega la versión 1.1.0-mock del conector y la regresión (caso 1) sigue en verde.
  const e2 = await escenario({ versionMock: '1.1.0-mock' });
  t.after(() => e2.cerrar());
  const s2 = enviar(e2, ticketNuevo('T-1501'));
  await drenarCola(e2.db, e2.deps);
  assert.equal(obtenerSolicitud(e2.db, s2.id)!.estado, 'COMPLETED');
  assert.equal(trabajosDeSolicitud(e2.db, s2.id)[0].versionConector, '1.1.0-mock');
  assert.equal(e2.mock.stats().emisiones, 1);
});
