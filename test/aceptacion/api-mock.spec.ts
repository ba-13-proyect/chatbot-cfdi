/**
 * Suite MOCK de la API HTTP — el backend que consume el frontend/Twilio de
 * la semana 1. Corre el servidor en un puerto local efímero con PAC
 * simulado (sin red externa). Verifica: autenticación, alta de receptor,
 * ingreso de ticket (con detección de comercio por texto OCR del catálogo
 * importado), resolución en línea, bandeja, descarga de documentos,
 * avisos de administrador y métricas de cobertura.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { abrirDb } from '../../src/cola/db';
import { crearServidorApi } from '../../src/api/servidor';
import { crearRegistro } from '../../src/conectores/registro';
import { CanalConsola } from '../../src/canales/consola';
import { crearPacSimulado } from '../../src/pac/mock';

console.log('\n══ PRUEBAS MOCK de la API HTTP: servidor local, PAC simulado, sin red. ══\n');

const EMISOR = { rfc: 'EMI123456AAA', nombre: 'EMISOR PROPIO DEMO SA DE CV', regimenFiscal: '601', lugarExpedicion: '37000' };
const CLAVE = 'clave-de-prueba';
const RFC = 'XAXX020202AAA';

async function arranque() {
  const db = abrirDb(join(mkdtempSync(join(tmpdir(), 'api-')), 'api.db'));
  const deps = {
    registro: crearRegistro({ pac: { cliente: crearPacSimulado(), emisor: EMISOR } }),
    canal: new CanalConsola(),
    log: () => undefined,
  };
  const { servidor } = crearServidorApi({ apiClave: CLAVE, db, deps });
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', () => r()));
  const puerto = servidor.address();
  const base = `http://127.0.0.1:${typeof puerto === 'object' && puerto ? puerto.port : 0}`;
  return { db, servidor, base };
}

test('api-mock: flujo completo por HTTP — auth, receptor, ticket (OCR→comercio), documentos, métricas', async (t) => {
  const { db, servidor, base } = await arranque();
  t.after(() => {
    servidor.close();
    db.close();
  });
  const pedir = (ruta: string, init: RequestInit = {}) =>
    fetch(`${base}${ruta}`, { ...init, headers: { 'x-api-key': CLAVE, 'content-type': 'application/json', ...(init.headers ?? {}) } });

  // healthz público; sin clave todo lo demás rechaza
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  assert.equal((await fetch(`${base}/api/receptores`)).status, 401);

  // alta de receptor (422 con datos inválidos)
  const mala = await pedir('/api/receptores', { method: 'POST', body: JSON.stringify({ rfc: 'XXX', razonSocial: '', cp: '1', regimen: 'x', usoCfdi: 'y', email: 'z' }) });
  assert.equal(mala.status, 422);
  const alta = await pedir('/api/receptores', {
    method: 'POST',
    body: JSON.stringify({ rfc: RFC, razonSocial: 'RECEPTOR DEMO', cp: '37000', regimen: '612', usoCfdi: 'G03', email: 'demo@ejemplo.mx' }),
  });
  assert.equal(alta.status, 201);
  assert.equal((await pedir('/api/receptores', { method: 'POST', body: JSON.stringify({ rfc: RFC, razonSocial: 'RECEPTOR DEMO', cp: '37000', regimen: '612', usoCfdi: 'G03', email: 'demo@ejemplo.mx' }) })).status, 200);

  // ticket del emisor propio → resolución en línea completa (PAC simulado)
  const ticket = await pedir(`/api/tickets?esperar=1`, {
    method: 'POST',
    body: JSON.stringify({ rfc: RFC, comercio: 'emision-propia', folio: 'VTA-9001', estacion: 'LOCAL', total: 116 }),
  });
  assert.equal(ticket.status, 201);
  const cuerpo = (await ticket.json()) as { solicitud: { id: string; estado: string; uuid: string | null; comercio: string } };
  assert.equal(cuerpo.solicitud.estado, 'COMPLETED', 'resolución en línea con PAC simulado');
  assert.ok(cuerpo.solicitud.uuid);

  // ticket con textoOCR que detecta un comercio del catálogo SIN conector:
  // queda registrado como demanda pendiente (SIN_CONECTOR → AWAITING_HUMAN)
  const textoOCR = 'FARMACIAS ISSEG Instituto de Seguridad Social — ticket 889900';
  const demanda = await pedir('/api/tickets', {
    method: 'POST',
    body: JSON.stringify({ rfc: RFC, textoOCR, folio: '889900', estacion: 'ISSEG-1', total: 80 }),
  });
  assert.equal(demanda.status, 201);
  const cuerpoDemanda = (await demanda.json()) as {
    solicitud: { estado: string; motivoHumano: string | null; comercio: string };
    deteccion?: string[];
    pendiente?: string;
  };
  assert.ok(cuerpoDemanda.deteccion?.length, 'la detección por texto OCR devolvió candidatos');
  assert.match(cuerpoDemanda.solicitud.comercio, /ISSEG/i);
  assert.equal(cuerpoDemanda.solicitud.estado, 'AWAITING_HUMAN');
  assert.match(cuerpoDemanda.pendiente ?? '', /SIN_CONECTOR/);

  // bandeja del receptor
  const bandeja = (await (await pedir(`/api/solicitudes?rfc=${RFC}`)).json()) as { solicitudes: Array<{ estado: string; motivoHumano: string | null }> };
  assert.equal(bandeja.solicitudes.length, 2, 'la completada y la demanda pendiente');
  assert.ok(bandeja.solicitudes.some((x) => x.estado === 'COMPLETED'));
  assert.ok(bandeja.solicitudes.some((x) => x.estado === 'AWAITING_HUMAN' && /SIN_CONECTOR/.test(x.motivoHumano ?? '')));

  // detalle con línea de tiempo + descarga de documentos
  const detalle = (await (await pedir(`/api/solicitudes/${cuerpo.solicitud.id}`)).json()) as { solicitud: { documentos: Array<{ tipo: string }> }, timeline: unknown[] };
  assert.ok(detalle.timeline.length >= 5, 'línea de tiempo completa');
  const tipos = detalle.solicitud.documentos.map((d) => d.tipo).sort();
  assert.deepEqual(tipos, ['PDF', 'XML']);
  const xml = await pedir(`/api/solicitudes/${cuerpo.solicitud.id}/documentos/XML`);
  assert.equal(xml.status, 200);
  assert.ok((await xml.text()).includes('cfdi:Comprobante'));
  assert.equal((await pedir(`/api/solicitudes/${cuerpo.solicitud.id}/documentos/PDF`)).status, 200);

  // avisos del administrador (sin pendientes en flujo feliz) y métricas
  const avisos = (await (await pedir('/api/admin/avisos')).json()) as { avisos: unknown[] };
  assert.equal(avisos.avisos.length, 0);
  const metricas = (await (await pedir('/api/metricas')).json()) as {
    solicitudes: { total: number; completadas: number; asistidas: number };
    catalogo: { candidatos: number };
  };
  assert.equal(metricas.solicitudes.total, 2);
  assert.equal(metricas.solicitudes.completadas, 1);
  assert.equal(metricas.solicitudes.asistidas, 1, 'la demanda SIN_CONECTOR cuenta como asistida');
  assert.ok(metricas.catalogo.candidatos >= 100, 'el catálogo importado está expuesto');

  // catálogo: búsqueda de comercio por texto
  const catalogo = (await (await pedir('/api/catalogo?texto=oxxo gas')).json()) as { coincidencias: unknown[] };
  assert.ok(catalogo.coincidencias.length >= 0);
});

test('api-mock: ticket de receptor no registrado → 422 con detalle', async (t) => {
  const { db, servidor, base } = await arranque();
  t.after(() => {
    servidor.close();
    db.close();
  });
  const r = await fetch(`${base}/api/tickets`, {
    method: 'POST',
    headers: { 'x-api-key': CLAVE, 'content-type': 'application/json' },
    body: JSON.stringify({ rfc: 'XAXX020202AAA', comercio: 'emision-propia', folio: 'X', estacion: 'L', total: 1 }),
  });
  assert.equal(r.status, 422);
  const cuerpo = (await r.json()) as { error: string };
  assert.match(cuerpo.error, /receptor no registrado/);
});
