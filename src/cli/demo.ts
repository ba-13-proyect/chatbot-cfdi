/**
 * Demo M1 — criterio de salida tangible:
 *  1. Levanta el portal mock.
 *  2. Registra 3 solicitudes (una con evento duplicado → idempotencia nivel 1).
 *  3. Drena la cola (worker en proceso, cuotas activas).
 *  4. Imprime la línea de tiempo completa de cada solicitud.
 * El caso de kill -9 está en la suite de aceptación (caso 9).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { abrirDb } from '../cola/db';
import { admitirSolicitud } from '../nucleo/orquestador';
import { drenarCola } from '../cola/worker';
import { crearRegistro } from '../conectores/registro';
import { CanalConsola } from '../canales/consola';
import { listarEventos, obtenerSolicitud } from '../nucleo/solicitudes';
import { documentosDe } from '../documentos/documentStore';
import { crearPortalMock } from '../../test/portal-mock/servidor';
import type { SolicitudNueva } from '../nucleo/modelo';

const receptor = {
  rfc: 'XAXX020202AAA',
  razonSocial: 'RECEPTOR DEMO',
  cp: '37000',
  regimen: '612',
  usoCfdi: 'G03',
  email: 'demo@ejemplo.mx',
};

function ticket(folio: string, total: number): SolicitudNueva['ticket'] {
  return { comercio: 'gasomock', folio, estacion: 'E0001', fecha: '2026-12-31', total };
}

async function main(): Promise<void> {
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('  Plataforma CFDI — Demo Milestone 1');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

  const mock = await crearPortalMock(0);
  const dir = mkdtempSync(join(tmpdir(), 'plataforma-cfdi-demo-'));
  const db = abrirDb(join(dir, 'demo.db'));
  const deps = {
    registro: crearRegistro({ mockUrl: mock.url }),
    canal: new CanalConsola(),
    log: () => undefined,
  };

  try {
    const solicitudes: Array<{ id: string; folio: string }> = [];

    for (const [folio, total] of [['T-101', 150], ['T-102', 320.5], ['T-103', 89.9]] as Array<[string, number]>) {
      const { solicitud } = admitirSolicitud(db, deps, {
        eventoOrigenId: `demo-${folio}`, ticket: ticket(folio, total), receptor, cuentaId: 'cuenta-1',
      });
      solicitudes.push({ id: solicitud.id, folio });
    }

    // Evento duplicado: idempotencia nivel 1 — no crea una segunda solicitud.
    const duplicada = admitirSolicitud(db, deps, {
      eventoOrigenId: 'demo-T-101', ticket: ticket('T-101', 150), receptor, cuentaId: 'cuenta-1',
    });
    console.log(`♻️  Evento duplicado devolvió la solicitud existente: ${duplicada.solicitud.id === solicitudes[0].id ? 'SÍ' : 'NO'}\n`);

    console.log('⚙️  Drenando la cola…');
    await drenarCola(db, deps, { staleMs: 1500 });

    let ok = true;
    for (const { id, folio } of solicitudes) {
      const s = obtenerSolicitud(db, id)!;
      const docs = documentosDe(db, id);
      console.log(`\n🧾 ${folio} → ${s.estado} (uuid ${s.uuid ?? '—'})`);
      for (const d of docs) console.log(`   ${d.tipo}: ${d.tamano}B sha256=${d.hash.slice(0, 12)}…`);
      for (const e of listarEventos(db, id)) {
        console.log(`   ${e.estadoAnterior ?? '∅'} → ${e.estadoNuevo}${e.detalle ? ` (${e.detalle})` : ''}`);
      }
      if (s.estado !== 'COMPLETED') ok = false;
    }

    const stats = mock.stats();
    console.log(`\n📊 Portal mock: emisiones=${stats.emisiones}, concurrencia máxima=${stats.maxConcurrentes}`);
    console.log(`   Solicitudes creadas: ${solicitudes.length} (el evento duplicado no creó ninguna nueva)`);

    console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    console.log(ok && stats.emisiones === solicitudes.length
      ? '✅ M1 OK: todas las solicitudes completaron sin emisiones duplicadas.'
      : '❌ Revisar: alguna solicitud no completó o hubo emisión extra.');
    console.log('   Prueba de supervivencia (kill -9): npm test → caso 9.');
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    process.exitCode = ok ? 0 : 1;
  } finally {
    db.close();
    await mock.cerrar();
  }
}

main().catch((e) => {
  console.error('Error en demo:', e);
  process.exit(1);
});
