/**
 * CLI: registro y consulta del perfil fiscal del receptor (centro del dominio).
 *
 *   npm run receptor -- --rfc XAXX010101000 --razon "NOMBRE COMPLETO" --cp 50700 \
 *                       --regimen 605 --uso S01 --email correo@ejemplo.mx
 *   npm run receptor -- --lista
 *
 * El perfil se registra UNA vez y cada ticket lo referencia por RFC.
 * Régimen y uso CFDI deben coincidir con la Constancia de Situación Fiscal.
 */
import { abrirDb } from '../cola/db';
import { listarReceptores, registrarReceptor } from '../receptores/receptores';
import 'dotenv/config';

function arg(nombre: string, defecto?: string): string | undefined {
  const i = process.argv.indexOf(`--${nombre}`);
  if (i === -1) return defecto;
  return process.argv[i + 1];
}

/** Bandera booleana (sin valor): --lista. */
function bandera(nombre: string): boolean {
  return process.argv.includes(`--${nombre}`);
}

const db = abrirDb(arg('db') ?? 'data/plataforma.db');

if (bandera('lista')) {
  const perfiles = listarReceptores(db);
  if (perfiles.length === 0) {
    console.log('No hay receptores registrados.');
  } else {
    console.log(`\n👤 Receptores registrados (${perfiles.length}):`);
    for (const p of perfiles) {
      console.log(`   ${p.rfc}  ${p.razonSocial}`);
      console.log(`      cp=${p.cp} régimen=${p.regimen} uso=${p.usoCfdi} correo=${p.email}`);
    }
  }
  db.close();
} else {
  const faltantes = ['rfc', 'razon', 'cp', 'regimen', 'uso', 'email'].filter((n) => !arg(n));
  if (faltantes.length > 0) {
    console.error(`Faltan argumentos: ${faltantes.join(', ')}.`);
    console.error('Uso: npm run receptor -- --rfc … --razon "…" --cp 12345 --regimen 612 --uso G03 --email …');
    process.exit(1);
  }
  try {
    const { receptor, yaExistia } = registrarReceptor(db, {
      rfc: arg('rfc')!,
      razonSocial: arg('razon')!,
      cp: arg('cp')!,
      regimen: arg('regimen')!,
      usoCfdi: arg('uso')!,
      email: arg('email')!,
    });
    console.log(`${yaExistia ? '♻️  perfil actualizado' : '🆕 receptor registrado'}: ${receptor.rfc} (${receptor.razonSocial})`);
    console.log(`   régimen=${receptor.regimen} uso=${receptor.usoCfdi} cp=${receptor.cp} correo=${receptor.email}`);
    db.close();
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
