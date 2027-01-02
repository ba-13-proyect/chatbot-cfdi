/**
 * Suite MOCK del flujo de producto centrado en el RECEPTOR — corre contra
 * el portal simulado local (test/portal-mock/servidor.ts); el portal real
 * no participa. Verifica la maquinaria de producto, no la cobertura:
 *
 *   perfil → ingreso de ticket → estados y pendientes → avisos al
 *   administrador → reanudación segura → documentos consultables.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { abrirDb, type DB } from '../../src/cola/db';
import { drenarCola } from '../../src/cola/worker';
import { crearRegistro } from '../../src/conectores/registro';
import { CanalConsola } from '../../src/canales/consola';
import { obtenerSolicitud } from '../../src/nucleo/solicitudes';
import { documentosDe } from '../../src/documentos/documentStore';
import { reanudarTrabajoSuspendido } from '../../src/cola/colaDurable';
import { avisosPendientes, atenderAviso } from '../../src/avisos/avisos';
import { registrarReceptor, solicitarFacturaReceptor, solicitudesDeReceptor } from '../../src/receptores/receptores';
import { crearPortalMock } from '../portal-mock/servidor';
import type { Deps } from '../../src/nucleo/orquestador';

console.log('\n══ PRUEBAS MOCK del flujo de receptor: portal simulado local. El portal real NO participa. ══\n');

const RFC = 'XAXX020202AAA';

test('flujo-receptor-mock: perfil → ticket → factura lista con documentos; el perfil actualiza sin mutar lo emitido', async (t) => {
  const mock = await crearPortalMock(0);
  t.after(() => mock.cerrar());
  const db = abrirDb(join(mkdtempSync(join(tmpdir(), 'flujo-rec-')), 'flujo.db'));
  t.after(() => db.close());
  const deps: Deps = { registro: crearRegistro({ mockUrl: mock.url }), canal: new CanalConsola(), log: () => undefined };

  // Registro del perfil (una vez) — el ticket solo lo referencia
  const { receptor, yaExistia } = registrarReceptor(db, {
    rfc: RFC, razonSocial: 'RECEPTOR DEMO', cp: '37000', regimen: '612', usoCfdi: 'G03', email: 'antes@ejemplo.mx',
  });
  assert.equal(yaExistia, false);
  assert.equal(receptor.rfc, RFC);

  // Ingreso del ticket recibido
  const { solicitud } = solicitarFacturaReceptor(db, deps, {
    eventoOrigenId: 'flujo-1',
    ticket: { comercio: 'gasomock', folio: 'T-900', estacion: 'E0001', fecha: '2027-01-02', total: 150 },
    rfc: RFC,
  });
  await drenarCola(db, deps);

  const final = obtenerSolicitud(db, solicitud.id)!;
  assert.equal(final.estado, 'COMPLETED');
  assert.ok(final.uuid, 'CFDI emitido y registrado');
  const docs = documentosDe(db, solicitud.id).map((d) => d.tipo).sort();
  assert.deepEqual(docs, ['PDF', 'XML'], 'XML y PDF recuperados y consultables');
  assert.equal(avisosPendientes(db).length, 0, 'éxito no genera avisos al administrador');

  // El perfil se actualiza; lo ya emitido conserva sus datos (inmutabilidad)
  registrarReceptor(db, {
    rfc: RFC, razonSocial: 'RECEPTOR DEMO', cp: '37000', regimen: '612', usoCfdi: 'G03', email: 'despues@ejemplo.mx',
  });
  const emitida = obtenerSolicitud(db, solicitud.id)!;
  assert.equal(emitida.receptor.email, 'antes@ejemplo.mx', 'la solicitud emitida no muta con el perfil');
  assert.equal(solicitudesDeReceptor(db, RFC).length, 1, 'bandeja del receptor con su solicitud');
});

test('flujo-receptor-mock: pendientes y avisos — sesión que exige humano avisa al admin, se reanuda seguro, y el fallo terminal avisa', async (t) => {
  const mock = await crearPortalMock(0);
  t.after(() => mock.cerrar());
  const db = abrirDb(join(mkdtempSync(join(tmpdir(), 'flujo-rec-')), 'flujo.db'));
  t.after(() => db.close());
  const deps: Deps = { registro: crearRegistro({ mockUrl: mock.url }), canal: new CanalConsola(), log: () => undefined };
  registrarReceptor(db, {
    rfc: RFC, razonSocial: 'RECEPTOR DEMO', cp: '37000', regimen: '612', usoCfdi: 'G03', email: 'demo@ejemplo.mx',
  });

  // El portal exige intervención humana (sesión expirada)
  mock.setModo('sesion_expirada');
  const s1 = solicitarFacturaReceptor(db, deps, {
    eventoOrigenId: 'flujo-2a',
    ticket: { comercio: 'gasomock', folio: 'T-901', estacion: 'E0001', fecha: '2027-01-02', total: 100 },
    rfc: RFC,
  }).solicitud;
  await drenarCola(db, deps);
  assert.equal(obtenerSolicitud(db, s1.id)!.estado, 'AWAITING_HUMAN');

  const avisos = avisosPendientes(db);
  assert.equal(avisos.length, 1, 'el administrador recibió exactamente el aviso');
  assert.equal(avisos[0].tipo, 'INTERVENCION_HUMANA');
  assert.equal(avisos[0].solicitudId, s1.id);
  assert.equal(avisos[0].mensaje, 'SESION_EXPIRADA');

  // El operador atiende el aviso y reanuda la cola: la reanudación consulta
  // antes de emitir (nunca re-emite a ciegas)
  assert.equal(atenderAviso(db, avisos[0].id), true);
  assert.equal(avisosPendientes(db).length, 0);
  mock.setModo('normal');
  assert.equal(reanudarTrabajoSuspendido(db, s1.id), true);
  await drenarCola(db, deps);
  assert.equal(obtenerSolicitud(db, s1.id)!.estado, 'COMPLETED');

  // Un ticket inválido cierra terminal y también avisa al administrador
  const s2 = solicitarFacturaReceptor(db, deps, {
    eventoOrigenId: 'flujo-2b',
    ticket: { comercio: 'gasomock', folio: 'NOEXISTE', estacion: 'E0001', fecha: '2027-01-02', total: 50 },
    rfc: RFC,
  }).solicitud;
  await drenarCola(db, deps);
  assert.equal(obtenerSolicitud(db, s2.id)!.estado, 'FAILED_FINAL');
  const avisosFinales = avisosPendientes(db);
  assert.equal(avisosFinales.length, 1);
  assert.equal(avisosFinales[0].tipo, 'FALLO_TERMINAL');
  assert.equal(avisosFinales[0].solicitudId, s2.id);
});
