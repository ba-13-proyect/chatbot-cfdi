/**
 * CLI: ingresa un ticket recibido y lo admite con el perfil del receptor.
 *
 *   npm run facturar -- --rfc XAXX010101000 --comercio gasomock \
 *                       --folio T-100 --estacion E0001 --total 150 --procesar
 *
 * El operador solo captura el ticket; los datos fiscales salen del perfil
 * registrado (npm run receptor). --procesar drena la cola en el mismo
 * proceso; sin él, usar `npm run worker` en paralelo.
 */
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

/** Bandera booleana (sin valor): --procesar, --lista, --si… */
function bandera(nombre: string): boolean {
  return process.argv.includes(`--${nombre}`);
}

const faltantes = ['rfc', 'folio', 'total'].filter((n) => !arg(n));
if (faltantes.length > 0) {
  console.error(`Faltan argumentos: ${faltantes.join(', ')}.`);
  console.error(
    'Uso: npm run facturar -- --rfc <RFC> --comercio <comercio> --folio <folio> ' +
      '--estacion <estacion> --total <importe> [--fecha YYYY-MM-DD] [--procesar]',
  );
  process.exit(1);
}

const db = abrirDb(arg('db') ?? 'data/plataforma.db');
const mockUrl = arg('mock') ?? process.env.MOCK_PORTAL_URL;
const deps = {
  registro: crearRegistro({ mockUrl }),
  canal: new CanalConsola(),
  log: (m: string) => console.log(`⚙️  ${m}`),
};

try {
  const { solicitud, yaExistia } = solicitarFacturaReceptor(db, deps, {
    eventoOrigenId: arg('evento') ?? `ticket_${Date.now()}`,
    ticket: {
      comercio: arg('comercio') ?? 'gasomock',
      folio: arg('folio')!,
      estacion: arg('estacion') ?? 'E0001',
      fecha: arg('fecha') ?? new Date().toISOString().slice(0, 10),
      total: Number(arg('total')!),
    },
    rfc: arg('rfc')!,
    cuentaId: arg('cuenta') ?? 'cuenta-1',
  });

  console.log(`${yaExistia ? '♻️  evento duplicado → ' : '🧾 '}${solicitud.id} (${solicitud.comercio}/${solicitud.ticket.folio}) estado=${solicitud.estado}`);

  if (bandera('procesar')) {
    await drenarCola(db, deps);
    const final = obtenerSolicitud(db, solicitud.id)!;
    console.log(`\nEstado final: ${final.estado}${final.motivoHumano ? ` (${final.motivoHumano})` : ''}`);
    if (final.uuid) console.log(`UUID: ${final.uuid}`);
    const docs = documentosDe(db, solicitud.id);
    for (const d of docs) console.log(`   📄 ${d.tipo} ${d.tamano}B`);
    if (final.estado === 'AWAITING_HUMAN') {
      console.log('   ⚠️  requiere intervención humana — ver `npm run admin` para el aviso del administrador.');
    }
    console.log('   Consulta: npm run bandeja -- --rfc ' + final.receptor.rfc);
  } else {
    console.log('   Procesa la cola: npm run worker  (o repite con --procesar)');
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
db.close();
