/**
 * CLI: CORRIDA REAL contra facturasoltec.com — proceso APARTE y opt-in.
 *
 *   $env:SOLTEC_HABILITADO = "1"
 *   npm run real:soltec -- --rfc <RFC_REGISTRADO> --folio <CODIGO_DE_BARRAS> \
 *                          --estacion 71126 --total <IMPORTE> [--si]
 *
 * Diferencias obligatorias con las pruebas (npm test / test:soltec-mock):
 *  - NO forma parte de npm test: es un proceso distinto y con nombre real.
 *  - Exige SOLTEC_HABILITADO=1 Y confirmación interactiva (o --si) tras
 *    mostrar exactamente qué se va a hacer: EMITIR UN CFDI REAL.
 *  - Requiere un perfil de receptor registrado (npm run receptor).
 *  - La evidencia queda marcada: data/evidencia/soltec-conector/<marca>/ y
 *    el id de solicitud se imprime para seguimiento (npm run estado).
 *
 * La primera corrida real es de CORRIDA DE CAPTURA: los selectores del
 * conector v0.9 provienen de la evidencia del observador y la bitácora
 * delimita cualquier diferencia.
 */
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { abrirDb } from '../cola/db';
import { drenarCola } from '../cola/worker';
import { crearRegistro } from '../conectores/registro';
import { CanalConsola } from '../canales/consola';
import { obtenerSolicitud } from '../nucleo/solicitudes';
import { documentosDe } from '../documentos/documentStore';
import { solicitarFacturaReceptor } from '../receptores/receptores';
import 'dotenv/config';

function arg(nombre: string, defecto?: string): string | undefined {
  const i = process.argv.indexOf(`--${nombre}`);
  if (i === -1) return defecto;
  return process.argv[i + 1];
}

/** Bandera booleana (sin valor): --si (omite la confirmación interactiva). */
function bandera(nombre: string): boolean {
  return process.argv.includes(`--${nombre}`);
}

if (process.env.SOLTEC_HABILITADO !== '1') {
  console.error('⛔ El conector real no está habilitado. Establece SOLTEC_HABILITADO=1 (ver .env.example).');
  process.exit(1);
}

const faltantes = ['rfc', 'folio', 'estacion', 'total'].filter((n) => !arg(n));
if (faltantes.length > 0) {
  console.error(`Faltan argumentos: ${faltantes.join(', ')}.`);
  console.error(
    'Uso: npm run real:soltec -- --rfc <RFC> --folio <CODIGO_DE_BARRAS> --estacion 71126 --total <IMPORTE> [--si]',
  );
  process.exit(1);
}

const db = abrirDb(arg('db') ?? 'data/plataforma.db');

// ── Confirmación explícita: esto no es una prueba ────────────────────────
const resumen =
  `Se va a EMITIR UN CFDI REAL en facturasoltec.com (Farmacias Similares):\n` +
  `   folio (código de barras): ${arg('folio')}\n` +
  `   estación (ClaveSimi):     ${arg('estacion')}\n` +
  `   total:                    $${arg('total')}\n` +
  `   receptor:                 ${arg('rfc')} (perfil registrado)`;

if (!bandera('si')) {
  console.log(`\n⚠️  CORRIDA REAL — no es una prueba contra el simulado.\n${resumen}\n`);
  const rl = createInterface({ input: stdin, output: stdout });
  const respuesta = (await rl.question('¿Emitir el CFDI real ahora? (escribe SI): ')).trim().toUpperCase();
  rl.close();
  if (respuesta !== 'SI') {
    console.log('Cancelado. Nada se emitió.');
    db.close();
    process.exit(0);
  }
} else {
  console.log(`\n⚠️  CORRIDA REAL (--si, sin confirmación interactiva)\n${resumen}\n`);
}

const deps = {
  registro: crearRegistro({}), // SOLTEC_HABILITADO=1 → registra Soltec contra el portal real
  canal: new CanalConsola(),
  log: (m: string) => console.log(`⚙️  ${m}`),
};

try {
  const { solicitud } = solicitarFacturaReceptor(db, deps, {
    eventoOrigenId: arg('evento') ?? `real_soltec_${Date.now()}`,
    ticket: {
      comercio: 'farmacias-similares',
      folio: arg('folio')!,
      estacion: arg('estacion')!,
      fecha: arg('fecha') ?? new Date().toISOString().slice(0, 10),
      total: Number(arg('total')!),
    },
    rfc: arg('rfc')!,
    cuentaId: arg('cuenta') ?? 'cuenta-soltec-1',
  });
  console.log(`🧾 Solicitud ${solicitud.id} admitida; ejecutando flujo completo…`);
  console.log('   Evidencia de esta corrida: data/evidencia/soltec-conector/<marca>/');

  await drenarCola(db, deps);

  const final = obtenerSolicitud(db, solicitud.id)!;
  console.log(`\nEstado final: ${final.estado}${final.motivoHumano ? ` (${final.motivoHumano})` : ''}`);
  if (final.uuid) console.log(`UUID del CFDI: ${final.uuid}`);
  const docs = documentosDe(db, solicitud.id);
  for (const d of docs) console.log(`   📄 ${d.tipo} ${d.tamano}B sha256=${d.hash.slice(0, 12)}…`);
  if (docs.length === 0 && final.estado !== 'FAILED_FINAL') {
    console.log('   ⚠️  sin documentos recuperados — revisa el aviso del administrador (npm run admin)');
  }
  if (final.estado === 'AWAITING_HUMAN') {
    console.log('   El portal exigió intervención o el resultado quedó incierto: NUNCA se re-emite a ciegas.');
    console.log('   Revisa la evidencia y el correo del receptor; la reanudación consulta antes de emitir.');
  }
  console.log(`\nLínea de tiempo: npm run estado -- --id ${final.id}`);
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
db.close();
