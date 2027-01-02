/**
 * Suite MOCK del conector Soltec — corre contra el portal SIMULADO local
 * (test/portal-mock/soltec.ts, con cabecera x-portal-simulado: 1) y NUNCA
 * toca facturasoltec.com. La validación contra el portal REAL es otro
 * proceso (npm run real:soltec, opt-in, ticket controlado) y NO forma
 * parte de npm test.
 *
 * Lo que sí verifica esta suite: la maquinaria común (contrato del conector
 * + máquina de estados + idempotencia + documentos + validación CFDI)
 * navegando formularios POST→303 con la forma observada.
 *
 * Requisitos locales: Playwright con navegador (canal msedge o
 * npx playwright install chromium). Para saltarla: SOLTEC_SKIP=1.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { abrirDb, type DB } from '../../src/cola/db';
import { admitirSolicitud, type Deps } from '../../src/nucleo/orquestador';
import { drenarCola } from '../../src/cola/worker';
import { crearRegistro } from '../../src/conectores/registro';
import { CanalConsola } from '../../src/canales/consola';
import { listarEventos, obtenerSolicitud } from '../../src/nucleo/solicitudes';
import { obtenerDocumento } from '../../src/documentos/documentStore';
import { validarXmlCfdi, validarPdf } from '../../src/documentos/validadorCfdi';
import { crearPortalSoltec } from '../portal-mock/soltec';
import type { SolicitudNueva } from '../../src/nucleo/modelo';

console.log('\n══ PRUEBAS MOCK: portal simulado local (x-portal-simulado). El portal real NO participa. ══\n');

const RECEPTOR = {
  rfc: 'XAXX020202AAA',
  razonSocial: 'RECEPTOR DEMO',
  cp: '37000',
  regimen: '612',
  usoCfdi: 'G03',
  email: 'demo@ejemplo.mx',
};

const OMITIR = process.env.SOLTEC_SKIP === '1' || process.env.SIN_NAVEGADOR === '1';

function nuevaSolicitud(folio: string, evento: string, total = 78.75): SolicitudNueva {
  return {
    eventoOrigenId: evento,
    ticket: { comercio: 'farmacias-similares', folio, estacion: '71126', fecha: '2027-01-02', total },
    receptor: RECEPTOR,
    cuentaId: 'cuenta-1',
  };
}

test('soltec-mock: emisión completa por navegador → COMPLETED con XML y PDF validados', { skip: OMITIR, timeout: 180_000 }, async (t) => {
  const portal = await crearPortalSoltec(0, [{ codigoBarras: '7501234567890', total: 78.75 }]);
  t.after(() => portal.cerrar());
  const db = abrirDb(join(mkdtempSync(join(tmpdir(), 'm2-soltec-')), 'soltec.db'));
  t.after(() => db.close());
  const deps: Deps = {
    registro: crearRegistro({ soltecUrl: portal.url }),
    canal: new CanalConsola(),
    log: () => undefined,
  };

  const { solicitud } = admitirSolicitud(db, deps, nuevaSolicitud('7501234567890', 'soltec-e2e-1'));
  await drenarCola(db, deps);

  const final = obtenerSolicitud(db, solicitud.id)!;
  assert.equal(final.estado, 'COMPLETED', `estado final inesperado: ${final.estado}`);
  assert.ok(final.uuid, 'debe registrar el UUID del CFDI emitido');
  assert.equal(portal.stats().emisiones, 1, 'exactamente una emisión en el portal');

  const xml = obtenerDocumento(db, solicitud.id, 'XML')!;
  const pdf = obtenerDocumento(db, solicitud.id, 'PDF')!;
  assert.deepEqual(
    validarXmlCfdi(xml.contenido, { uuid: final.uuid!, receptorRfc: RECEPTOR.rfc, total: 78.75 }),
    [],
    'el XML debe corresponder a la solicitud',
  );
  assert.deepEqual(validarPdf(pdf.contenido), [], 'el PDF debe ser legible');
});

test('soltec-mock: segunda solicitud del mismo ticket reutiliza la emisión (idempotencia de negocio)', { skip: OMITIR, timeout: 180_000 }, async (t) => {
  const portal = await crearPortalSoltec(0, [{ codigoBarras: '7501234567891', total: 120.5 }]);
  t.after(() => portal.cerrar());
  const db = abrirDb(join(mkdtempSync(join(tmpdir(), 'm2-soltec-')), 'soltec.db'));
  t.after(() => db.close());
  const deps: Deps = {
    registro: crearRegistro({ soltecUrl: portal.url }),
    canal: new CanalConsola(),
    log: () => undefined,
  };

  const primera = admitirSolicitud(db, deps, nuevaSolicitud('7501234567891', 'soltec-idem-1', 120.5)).solicitud;
  const segunda = admitirSolicitud(db, deps, nuevaSolicitud('7501234567891', 'soltec-idem-2', 120.5)).solicitud;
  await drenarCola(db, deps);

  const fin1 = obtenerSolicitud(db, primera.id)!;
  const fin2 = obtenerSolicitud(db, segunda.id)!;
  assert.equal(fin1.estado, 'COMPLETED');
  assert.equal(fin2.estado, 'COMPLETED');
  assert.equal(fin2.uuid, fin1.uuid, 'misma llave de negocio (comercio, folio, RFC) → misma emisión');
  assert.equal(portal.stats().emisiones, 1, 'el portal no debe emitir dos veces');
  assert.ok(obtenerDocumento(db, segunda.id, 'XML'), 'la segunda solicitud también recupera el XML');
});

test('soltec-mock: ticket inexistente → FAILED_FINAL sin emisión', { skip: OMITIR, timeout: 180_000 }, async (t) => {
  const portal = await crearPortalSoltec(0, []);
  t.after(() => portal.cerrar());
  const db = abrirDb(join(mkdtempSync(join(tmpdir(), 'm2-soltec-')), 'soltec.db'));
  t.after(() => db.close());
  const deps: Deps = {
    registro: crearRegistro({ soltecUrl: portal.url }),
    canal: new CanalConsola(),
    log: () => undefined,
  };

  const { solicitud } = admitirSolicitud(db, deps, nuevaSolicitud('NOEXISTE9999', 'soltec-invalido-1'));
  await drenarCola(db, deps);

  const final = obtenerSolicitud(db, solicitud.id)!;
  assert.equal(final.estado, 'FAILED_FINAL');
  const eventos = listarEventos(db, solicitud.id);
  const fallo = eventos.find((ev) => ev.estadoNuevo === 'FAILED_FINAL');
  assert.match(fallo?.detalle ?? '', /TICKET_INVALIDO/, `detalle inesperado: ${fallo?.detalle}`);
  assert.equal(portal.stats().emisiones, 0, 'nada se emite para un ticket inválido');
});
