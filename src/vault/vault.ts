/**
 * Session Vault (M3) — sesiones/cookies de portales cifradas EN REPOSO y
 * aisladas POR CUENTA (adaptación del patrón save-session.js/storageState
 * de los donantes, corrigiendo sus carencias: archivo global, sin cifrado,
 * sin expiración, sin aislamiento).
 *
 *  · Cifrado AES-256-GCM; la clave llega por VAULT_CLAVE (hex/base64 de 32
 *    bytes, o passphrase de la que se deriva con scrypt). NUNCA en la BD.
 *  · Aislamiento por (cuenta, conector): la sesión de una cuenta no puede
 *    usarse desde otra.
 *  · Expiración activa: las sesiones vencen (rotación programada del portal).
 *  · Rotación de clave: re-cifra todo el vault con una clave nueva.
 *
 * Sin VAULT_CLAVE el vault queda INACTIVO: ningún conector puede persistir
 * sesiones (falla explícito, no silencioso).
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';

export type ContenidoSesion = Record<string, unknown>;

interface SobreCifrado {
  v: 1;
  iv: string; // base64
  texto: string; // base64 (cifrado AES-256-GCM)
  tag: string; // base64 (autenticación)
  creadoEn: string;
  expiraEn: string | null;
  cuenta: string;
  conector: string;
}

export class VaultSesiones {
  private clave: Buffer; // mutable: la rotación la reemplaza
  private readonly almacen = new Map<string, SobreCifrado>();

  /**
   * @param claveSpec VAULT_CLAVE: 64 hex / 44 base64 (32 bytes) o passphrase.
   */
  constructor(claveSpec: string | undefined) {
    if (!claveSpec) {
      throw new Error('VAULT_INACTIVO: define VAULT_CLAVE para habilitar la bóveda de sesiones');
    }
    this.clave = VaultSesiones.derivarClave(claveSpec);
  }

  private static derivarClave(claveSpec: string): Buffer {
    if (/^[0-9a-f]{64}$/i.test(claveSpec)) return Buffer.from(claveSpec, 'hex');
    if (claveSpec.length === 44 && /^[A-Za-z0-9+/]+=*$/.test(claveSpec)) return Buffer.from(claveSpec, 'base64');
    return scryptSync(claveSpec, 'plataforma-cfdi-vault', 32);
  }

  private cifrar(plain: string): { iv: string; texto: string; tag: string } {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.clave, iv);
    const texto = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return { iv: iv.toString('base64'), texto: texto.toString('base64'), tag: c.getAuthTag().toString('base64') };
  }

  private descifrar(s: SobreCifrado): string {
    const d = createDecipheriv('aes-256-gcm', this.clave, Buffer.from(s.iv, 'base64'));
    d.setAuthTag(Buffer.from(s.tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(s.texto, 'base64')), d.final()]).toString('utf8');
  }

  private llave(cuenta: string, conector: string): string {
    return `${cuenta}::${conector}`;
  }

  /** Guarda la sesión de una cuenta para un conector (reemplaza la previa). */
  guardar(cuenta: string, conector: string, contenido: ContenidoSesion, ttlMs?: number): void {
    const ahora = Date.now();
    const { iv, texto, tag } = this.cifrar(JSON.stringify(contenido));
    this.almacen.set(this.llave(cuenta, conector), {
      v: 1, iv, texto, tag,
      creadoEn: new Date(ahora).toISOString(),
      expiraEn: ttlMs ? new Date(ahora + ttlMs).toISOString() : null,
      cuenta, conector,
    });
  }

  /** Lee la sesión vigente (null si no existe, expiró o es de otra cuenta). */
  leer(cuenta: string, conector: string): ContenidoSesion | null {
    const s = this.almacen.get(this.llave(cuenta, conector));
    if (!s) return null;
    if (s.expiraEn && new Date(s.expiraEn).getTime() < Date.now()) {
      this.almacen.delete(this.llave(cuenta, conector));
      return null;
    }
    return JSON.parse(this.descifrar(s)) as ContenidoSesion;
  }

  borrar(cuenta: string, conector: string): boolean {
    return this.almacen.delete(this.llave(cuenta, conector));
  }

  /** Invalida TODAS las sesiones de una cuenta (logout global). */
  invalidarCuenta(cuenta: string): number {
    let n = 0;
    for (const k of [...this.almacen.keys()]) {
      if (k.startsWith(`${cuenta}::`)) {
        this.almacen.delete(k);
        n += 1;
      }
    }
    return n;
  }

  /**
   * Rotación de clave: descifra con la clave vigente, re-cifra con la nueva
   * y la REEMPLAZA (el bug clásico sería re-cifrar sin sustituir la clave:
   * quedaría indescifrable con la vieja).
   */
  rotarClave(claveSpecNuevo: string): number {
    const nuevaClave = VaultSesiones.derivarClave(claveSpecNuevo);
    const reescritas = [...this.almacen.entries()].map(([k, s]) => {
      const claro = this.descifrar(s);
      return [k, claro, s] as const;
    });
    this.clave = nuevaClave;
    for (const [k, claro, previo] of reescritas) {
      const { iv, texto, tag } = this.cifrar(claro);
      this.almacen.set(k, { ...previo, iv, texto, tag });
    }
    return reescritas.length;
  }

  /** Huella de la clave (para verificar configuración SIN exponerla). */
  huellaClave(): string {
    return createHash('sha256').update(this.clave).digest('hex').slice(0, 16);
  }

  /** ¿La clave dada es la actual? (comparación en tiempo constante). */
  esClaveActual(claveSpec: string): boolean {
    try {
      return timingSafeEqual(this.clave, new VaultSesiones(claveSpec).clave);
    } catch {
      return false;
    }
  }

  size(): number {
    return this.almacen.size;
  }
}
