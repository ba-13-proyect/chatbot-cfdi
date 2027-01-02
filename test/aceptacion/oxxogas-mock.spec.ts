/**
 * Suite MOCK del conector OXXO Gas — corre contra el portal SIMULADO local
 * (test/portal-mock/oxxogas.ts, cabecera x-portal-simulado: 1) y NUNCA toca
 * facturacion.oxxogas.com. La corrida real (ticket de gasolina controlado,
 * corrida de captura) es aparte y NO forma parte de npm test.
 *
 * Semántica del portal: consultar con RFC+folio+total entrega la factura
 * (página pública /imprimir sin credenciales) — gasolineras es demanda
 * real. Requiere navegador local; para saltarla: OXXOGAS_SKIP=1.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { abrirDb } from '../../src/cola/db';
import { drenarCola } from '../../src/cola/worker';
import { crearRegistro } from '../../src/conectores/registro';
import { CanalConsola } from '../../src/canales/consola';
import { obtenerSolicitud } from '../../src/nucleo/solicitudes';
import { obtenerDocumento } from '../../src/documentos/documentStore';
import { validarXmlCfdi } from '../../src/documentos/validadorCfdi';
import { registrarReceptor, solicitarFacturaReceptor } from '../../src/receptores/receptores';
import { crearPortalOxxoGas } from '../portal-mock/oxxogas';

console.log('\n══ PRUEBAS MOCK de oxxoGas: portal simulado local (/imprimir). El portal real NO participa. ══\n');

const RFC = 'XAXX020202AAA';
const OMITIR = process.env.OXXOGAS_SKIP === '1' || process.env.SIN_NAVEGADOR === '1';

test('oxxogas-mock: consulta pública → COMPLETED con XML validado (emisor SGM950714DC2 del catálogo)', { skip: OMITIR, timeout: 180_000 }, async (t) => {
  const portal = await crearPortalOxxoGas(0, [{ folio: '4000123456', total: 464 }]);
  t.after(() => portal.cerrar());
  const db = abrirDb(join(mkdtempSync(join(tmpdir(), 'oxxogas-')), 'oxxogas.db'));
  t.after(() => db.close());
  const deps = {
    registro: crearRegistro({ oxxogasUrl: portal.url }),
    canal: new CanalConsola(),
    log: () => undefined,
  };
  registrarReceptor(db, {
    rfc: RFC, razonSocial: 'RECEPTOR DEMO', cp: '37000', regimen: '612', usoCfdi: 'G03', email: 'demo@ejemplo.mx',
  });

  const { solicitud } = solicitarFacturaReceptor(db, deps, {
    eventoOrigenId: 'oxxogas-1',
    ticket: { comercio: 'oxxogas', folio: '4000123456', estacion: 'OXXO-711', fecha: '2027-01-02', total: 464 },
    rfc: RFC,
  });
  await drenarCola(db, deps);

  const final = obtenerSolicitud(db, solicitud.id)!;
  assert.equal(final.estado, 'COMPLETED', 'la consulta pública entrega la factura por toda la máquina de estados');
  assert.ok(final.uuid);
  const xml = obtenerDocumento(db, solicitud.id, 'XML')!;
  assert.deepEqual(
    validarXmlCfdi(xml.contenido, { uuid: final.uuid!, receptorRfc: RFC, total: 464, emisorEsperado: 'SGM950714DC2' }),
    [],
    'el XML valida uuid + receptor + emisor esperado del catálogo + total',
  );
  assert.ok(obtenerDocumento(db, solicitud.id, 'PDF'), 'PDF descargado');
  assert.ok(portal.stats().descargas >= 2, 'el portal simulado sirvió las descargas');
});

test('oxxogas-mock: folio inexistente → FAILED_FINAL sin emisión', { skip: OMITIR, timeout: 180_000 }, async (t) => {
  const portal = await crearPortalOxxoGas(0, []);
  t.after(() => portal.cerrar());
  const db = abrirDb(join(mkdtempSync(join(tmpdir(), 'oxxogas-')), 'oxxogas2.db'));
  t.after(() => db.close());
  const deps = {
    registro: crearRegistro({ oxxogasUrl: portal.url }),
    canal: new CanalConsola(),
    log: () => undefined,
  };
  registrarReceptor(db, {
    rfc: RFC, razonSocial: 'RECEPTOR DEMO', cp: '37000', regimen: '612', usoCfdi: 'G03', email: 'demo@ejemplo.mx',
  });
  const { solicitud } = solicitarFacturaReceptor(db, deps, {
    eventoOrigenId: 'oxxogas-2',
    ticket: { comercio: 'oxxogas', folio: '9999', estacion: 'OXXO-711', fecha: '2027-01-02', total: 100 },
    rfc: RFC,
  });
  await drenarCola(db, deps);
  assert.equal(obtenerSolicitud(db, solicitud.id)!.estado, 'FAILED_FINAL');
});
