/**
 * CLI: administrador del sistema — avisos y pendientes operativos.
 *
 *   npm run admin                       (avisos pendientes + colas)
 *   npm run admin -- --atender 3        (marca el aviso 3 como atendido)
 *
 * Avisos = lo que exige decisión del OPERADOR: intervenciones humanas
 * (CAPTCHA, discrepancias de XML, resultados inciertos), fallos terminales
 * y reintentos agotados. Atender un aviso NO re-emite: la reanudación
 * segura la define la máquina de estados (reanudarTrabajoSuspendido).
 */
import { abrirDb } from '../cola/db';
import { atenderAviso, avisosPendientes } from '../avisos/avisos';
import { obtenerSolicitud } from '../nucleo/solicitudes';
import { trabajosSuspendidos } from '../cola/colaDurable';
import 'dotenv/config';

function arg(nombre: string, defecto?: string): string | undefined {
  const i = process.argv.indexOf(`--${nombre}`);
  if (i === -1) return defecto;
  return process.argv[i + 1];
}

const db = abrirDb(arg('db') ?? 'data/plataforma.db');

const atender = arg('atender');
if (atender) {
  const ok = atenderAviso(db, Number(atender));
  console.log(ok ? `✔️  aviso ${atender} atendido` : `El aviso ${atender} no existe o ya fue atendido`);
  db.close();
} else {
  const avisos = avisosPendientes(db);
  console.log(`\n🛠️  Avisos pendientes (${avisos.length}):`);
  if (avisos.length === 0) {
    console.log('   ninguno — todo fluye solo');
  } else {
    for (const a of avisos) {
      const s = a.solicitudId ? obtenerSolicitud(db, a.solicitudId) : null;
      console.log(`   [#${a.id}] ${a.tipo}  ${a.creadoEn.slice(0, 19)}`);
      console.log(`        ${a.mensaje}`);
      if (s) {
        console.log(`        → ${s.id} ${s.comercio}/${s.ticket.folio} receptor=${s.receptor.rfc} estado=${s.estado}`);
      }
    }
  }
  const suspendidos = trabajosSuspendidos(db);
  if (suspendidos.length > 0) {
    console.log(`\n⏸️  Trabajos suspendidos (${suspendidos.length}) — reanudar tras resolver la causa:`);
    for (const t of suspendidos) {
      console.log(`   ${t.id} solicitud=${t.solicitudId} intentos=${t.intentos}/${t.maxIntentos} err=${t.ultimoError ?? '—'}`);
    }
  }
  console.log('\nReanudación segura (consulta antes de re-emitir): ver README §Flujo de producto.');
  db.close();
}
