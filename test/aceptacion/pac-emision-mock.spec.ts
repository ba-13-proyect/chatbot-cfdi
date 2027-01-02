/**
 * Suite MOCK de emisión propia vía PAC — el PAC simulado (sin red ni
 * cuenta) timbra con UUID real-formato y el flujo completo pasa por la
 * máquina de estados: perfil → solicitud → timbrado → documentos
 * validados → COMPLETED → idempotencia de negocio.
 *
 * La validación contra Finkok DEMO/PROD es aparte (requiere cuenta y CSD
 * del emisor por entorno) y NO forma parte de npm test.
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
import { crearPacSimulado } from '../../src/pac/mock';

console.log('\n══ PRUEBAS MOCK de emisión propia: PAC simulado local, sin red. ══\n');

const EMISOR = { rfc: 'EMI123456AAA', nombre: 'EMISOR PROPIO DEMO SA DE CV', regimenFiscal: '601', lugarExpedicion: '37000' };
const RFC = 'XAXX020202AAA';

test('pac-mock: emisión propia completa → COMPLETED con XML validado (uuid, receptor, emisor, total)', async (t) => {
  const pac = crearPacSimulado();
  const db = abrirDb(join(mkdtempSync(join(tmpdir(), 'pac-')), 'pac.db'));
  t.after(() => db.close());
  const deps = {
    registro: crearRegistro({ pac: { cliente: pac, emisor: EMISOR } }),
    canal: new CanalConsola(),
    log: () => undefined,
  };

  registrarReceptor(db, {
    rfc: RFC, razonSocial: 'RECEPTOR DEMO', cp: '37000', regimen: '612', usoCfdi: 'G03', email: 'demo@ejemplo.mx',
  });

  const { solicitud } = solicitarFacturaReceptor(db, deps, {
    eventoOrigenId: 'pac-1',
    // total del ticket CON IVA incluido → el conector timbra el neto + 16%
    ticket: { comercio: 'emision-propia', folio: 'VTA-1001', estacion: 'LOCAL', fecha: '2027-01-02', total: 116 },
    rfc: RFC,
  });
  await drenarCola(db, deps);

  const final = obtenerSolicitud(db, solicitud.id)!;
  assert.equal(final.estado, 'COMPLETED', 'el timbrado fluye por toda la máquina de estados');
  assert.ok(final.uuid);
  assert.equal(pac.emisores(), 1, 'exactamente un timbrado');

  const xml = obtenerDocumento(db, solicitud.id, 'XML')!;
  assert.deepEqual(
    validarXmlCfdi(xml.contenido, { uuid: final.uuid!, receptorRfc: RFC, total: 116, emisorEsperado: EMISOR.rfc }),
    [],
    'el XML timbrado valida uuid + receptor + EMISOR + total',
  );
  assert.ok(obtenerDocumento(db, solicitud.id, 'PDF'), 'PDF recuperado');
});

test('pac-mock: segunda solicitud del mismo folio+receptor reutiliza el timbre (idempotencia)', async (t) => {
  const pac = crearPacSimulado();
  const db = abrirDb(join(mkdtempSync(join(tmpdir(), 'pac-')), 'pac2.db'));
  t.after(() => db.close());
  const deps = {
    registro: crearRegistro({ pac: { cliente: pac, emisor: EMISOR } }),
    canal: new CanalConsola(),
    log: () => undefined,
  };
  registrarReceptor(db, {
    rfc: RFC, razonSocial: 'RECEPTOR DEMO', cp: '37000', regimen: '612', usoCfdi: 'G03', email: 'demo@ejemplo.mx',
  });

  const s1 = solicitarFacturaReceptor(db, deps, {
    eventoOrigenId: 'pac-2a',
    ticket: { comercio: 'emision-propia', folio: 'VTA-2002', estacion: 'LOCAL', fecha: '2027-01-02', total: 232 },
    rfc: RFC,
  }).solicitud;
  const s2 = solicitarFacturaReceptor(db, deps, {
    eventoOrigenId: 'pac-2b',
    ticket: { comercio: 'emision-propia', folio: 'VTA-2002', estacion: 'LOCAL', fecha: '2027-01-02', total: 232 },
    rfc: RFC,
  }).solicitud;
  await drenarCola(db, deps);

  assert.equal(obtenerSolicitud(db, s1.id)!.estado, 'COMPLETED');
  assert.equal(obtenerSolicitud(db, s2.id)!.estado, 'COMPLETED');
  assert.equal(obtenerSolicitud(db, s2.id)!.uuid, obtenerSolicitud(db, s1.id)!.uuid);
  assert.equal(pac.emisores(), 1, 'el PAC no timbra dos veces la misma llave de negocio');
});

test('pac-mock: desglose multi-línea del ticket y guarda de consistencia', async (t) => {
  const pac = crearPacSimulado();
  const db = abrirDb(join(mkdtempSync(join(tmpdir(), 'pac-')), 'pac3.db'));
  t.after(() => db.close());
  const deps = {
    registro: crearRegistro({ pac: { cliente: pac, emisor: EMISOR } }),
    canal: new CanalConsola(),
    log: () => undefined,
  };
  registrarReceptor(db, {
    rfc: RFC, razonSocial: 'RECEPTOR DEMO', cp: '37000', regimen: '612', usoCfdi: 'G03', email: 'demo@ejemplo.mx',
  });

  // Dos líneas: 100 + 200 netos + 16% = 348.00 total del ticket
  const ok = solicitarFacturaReceptor(db, deps, {
    eventoOrigenId: 'pac-3a',
    ticket: {
      comercio: 'emision-propia', folio: 'VTA-3003', estacion: 'LOCAL', fecha: '2027-01-02', total: 348,
      conceptos: [
        { claveProdServ: '01010101', cantidad: 1, claveUnidad: 'H87', descripcion: 'producto uno', valorUnitario: 100 },
        { claveProdServ: '01010102', cantidad: 2, claveUnidad: 'H87', descripcion: 'producto dos', valorUnitario: 100 },
      ],
    },
    rfc: RFC,
  }).solicitud;
  await drenarCola(db, deps);
  const final = obtenerSolicitud(db, ok.id)!;
  assert.equal(final.estado, 'COMPLETED');
  const xml = obtenerDocumento(db, ok.id, 'XML')!.contenido.toString();
  assert.match(xml, /producto uno|PRODUCTO UNO/i);
  assert.match(xml, /producto dos|PRODUCTO DOS/i);
  assert.equal(pac.emisores(), 1);

  // Desglose que NO cuadra con el total → intervención humana, sin timbrar
  const mal = solicitarFacturaReceptor(db, deps, {
    eventoOrigenId: 'pac-3b',
    ticket: {
      comercio: 'emision-propia', folio: 'VTA-3004', estacion: 'LOCAL', fecha: '2027-01-02', total: 500,
      conceptos: [
        { claveProdServ: '01010101', cantidad: 1, claveUnidad: 'H87', descripcion: 'linea unica', valorUnitario: 100 },
      ],
    },
    rfc: RFC,
  }).solicitud;
  await drenarCola(db, deps);
  const finalMal = obtenerSolicitud(db, mal.id)!;
  assert.equal(finalMal.estado, 'AWAITING_HUMAN', 'el desglose inconsistente exige revisión, no falla terminal');
  assert.match(finalMal.motivoHumano ?? '', /CONCEPTOS_NO_CUADRAN/);
  assert.equal(pac.emisores(), 1, 'nunca se timbra un desglose inconsistente');
});
