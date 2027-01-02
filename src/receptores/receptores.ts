/**
 * Perfil fiscal del receptor — centro del dominio del producto.
 *
 * Un receptor (persona física o moral) factura a MUCHOS comercios; el
 * registro de conectores resuelve comercio→conector y ningún conector es el
 * alcance del producto (Soltec es un candidato más, intercambiable detrás
 * del flujo común). Adaptación del patrón profiles.ts del donante KlientIA:
 * el perfil se registra UNA vez y cada ticket lo referencia por RFC.
 *
 * La solicitud guarda una COPIA del perfil al momento de admitirla
 * (inmutabilidad transaccional): si el receptor actualiza su perfil, las
 * solicitudes previas conservan los datos con los que se emitieron.
 */
import type { DB } from '../cola/db';
import { ahora } from '../cola/db';
import type { Solicitud, TicketRef } from '../nucleo/modelo';
import { admitirSolicitud, type Deps } from '../nucleo/orquestador';
import { obtenerSolicitud } from '../nucleo/solicitudes';

export interface PerfilReceptor {
  rfc: string;
  razonSocial: string;
  cp: string;
  regimen: string;
  usoCfdi: string;
  email: string;
  creadoEn: string;
  actualizadoEn: string;
}

const RE_RFC = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/;
const RE_CP = /^\d{5}$/;
const RE_EMAIL = /^[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}$/;

function validarPerfil(p: Omit<PerfilReceptor, 'creadoEn' | 'actualizadoEn'>): string[] {
  const errores: string[] = [];
  if (!RE_RFC.test(p.rfc)) errores.push(`RFC con formato no válido: ${p.rfc}`);
  if (!p.razonSocial.trim()) errores.push('razón social/nombre completo requerido');
  if (!RE_CP.test(p.cp)) errores.push(`CP con formato no válido: ${p.cp}`);
  if (!/^\d{3}$/.test(p.regimen)) errores.push(`régimen debe ser clave SAT de 3 dígitos (p. ej. 612): ${p.regimen}`);
  if (!/^[A-Z]\d{2}$/.test(p.usoCfdi)) errores.push(`uso CFDI debe ser clave SAT (p. ej. G03): ${p.usoCfdi}`);
  if (!RE_EMAIL.test(p.email)) errores.push(`correo con formato no válido: ${p.email}`);
  return errores;
}

/** Registra o actualiza el perfil por RFC (idempotente por RFC). */
export function registrarReceptor(
  db: DB,
  datos: Omit<PerfilReceptor, 'creadoEn' | 'actualizadoEn'>,
): { receptor: PerfilReceptor; yaExistia: boolean } {
  const errores = validarPerfil(datos);
  if (errores.length > 0) {
    throw new Error(`PERFIL_INVALIDO:${errores.join('; ')}`);
  }
  const rfc = datos.rfc.toUpperCase();
  const yaExistia = Boolean(
    db.prepare('SELECT 1 AS x FROM receptores WHERE rfc = ?').get(rfc),
  );
  const ts = ahora();
  db.prepare(
    `INSERT INTO receptores (rfc, razon_social, cp, regimen, uso_cfdi, email, creado_en, actualizado_en)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(rfc) DO UPDATE SET
       razon_social = excluded.razon_social, cp = excluded.cp, regimen = excluded.regimen,
       uso_cfdi = excluded.uso_cfdi, email = excluded.email, actualizado_en = excluded.actualizado_en`,
  ).run(rfc, datos.razonSocial.trim(), datos.cp, datos.regimen, datos.usoCfdi, datos.email, ts, ts);
  return { receptor: obtenerReceptor(db, rfc)!, yaExistia };
}

export function obtenerReceptor(db: DB, rfc: string): PerfilReceptor | null {
  const r = db.prepare('SELECT * FROM receptores WHERE rfc = ?').get(rfc.toUpperCase()) as
    | Record<string, unknown>
    | undefined;
  if (!r) return null;
  return {
    rfc: r.rfc as string,
    razonSocial: r.razon_social as string,
    cp: r.cp as string,
    regimen: r.regimen as string,
    usoCfdi: r.uso_cfdi as string,
    email: r.email as string,
    creadoEn: r.creado_en as string,
    actualizadoEn: r.actualizado_en as string,
  };
}

export function listarReceptores(db: DB): PerfilReceptor[] {
  const filas = db.prepare('SELECT * FROM receptores ORDER BY creado_en').all() as Record<string, unknown>[];
  return filas.map((r) => ({
    rfc: r.rfc as string,
    razonSocial: r.razon_social as string,
    cp: r.cp as string,
    regimen: r.regimen as string,
    usoCfdi: r.uso_cfdi as string,
    email: r.email as string,
    creadoEn: r.creado_en as string,
    actualizadoEn: r.actualizado_en as string,
  }));
}

/**
 * Ingresa un ticket recibido y lo admite usando el perfil registrado del
 * receptor (por RFC). Es la puerta del flujo de producto: el operador no
 * repite datos fiscales por ticket.
 */
export function solicitarFacturaReceptor(
  db: DB,
  deps: Deps,
  entrada: {
    eventoOrigenId: string;
    ticket: TicketRef;
    rfc: string;
    cuentaId?: string;
    usuario?: string;
  },
): { solicitud: Solicitud; yaExistia: boolean } {
  const perfil = obtenerReceptor(db, entrada.rfc);
  if (!perfil) {
    throw new Error(`RECEPTOR_NO_REGISTRADO:${entrada.rfc} — regístralo primero (npm run receptor)`);
  }
  return admitirSolicitud(db, deps, {
    eventoOrigenId: entrada.eventoOrigenId,
    usuario: entrada.usuario,
    ticket: entrada.ticket,
    receptor: {
      rfc: perfil.rfc,
      razonSocial: perfil.razonSocial,
      cp: perfil.cp,
      regimen: perfil.regimen,
      usoCfdi: perfil.usoCfdi,
      email: perfil.email,
    },
    cuentaId: entrada.cuentaId ?? 'cuenta-1',
  });
}

/** Solicitudes del receptor (bandeja): estados y pendientes. */
export function solicitudesDeReceptor(db: DB, rfc: string): Solicitud[] {
  const filas = db
    .prepare('SELECT id FROM solicitudes WHERE receptor_rfc = ? ORDER BY creado_en DESC')
    .all(rfc.toUpperCase()) as Array<{ id: string }>;
  return filas.map((f) => obtenerSolicitud(db, f.id)).filter((s): s is Solicitud => s !== null);
}
