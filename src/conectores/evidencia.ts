/**
 * Evidencia y utilidades de navegador compartidas por los conectores
 * BROWSER (Soltec, oxxoGas…): bitácora JSONL + capturas por paso,
 * arranque de navegador (canal msedge → chromium → SOLTEC_BROWSER_PATH),
 * detección de CAPTCHA (NUNCA se resuelve: deriva a intervención humana)
 * y extracción de UUID.
 */
import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { ErrorIntervencionHumana } from '../nucleo/errores';

export const TIMEOUT_NAVEGACION_MS = 45_000;
export const TIMEOUT_PASO_MS = 30_000;
/** Selectores que delimitan un desafío humano. Nunca se resuelve: se reporta. */
export const SELECTOR_CAPTCHA = 'iframe[src*="recaptcha"], .g-recaptcha, [id*="captcha" i], canvas.captcha';
export const RE_UUID = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;

export class Bitacora {
  private readonly stream: WriteStream;
  constructor(paso: string, readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    this.stream = createWriteStream(join(dir, 'bitacora.jsonl'));
    this.log('BITACORA', `paso=${paso}`);
  }
  log(etapa: string, mensaje: string): void {
    this.stream.write(`${JSON.stringify({ ts: new Date().toISOString(), etapa, mensaje })}\n`);
  }
  async captura(page: Page, nombre: string): Promise<void> {
    try {
      await page.screenshot({ path: join(this.dir, `${nombre}.png`) });
      this.log('CAPTURA_OK', nombre);
    } catch {
      // la página puede estar navegando o cerrándose
    }
  }
  cerrar(): void {
    this.stream.end();
  }
}

export function nuevaBitacora(conector: string, paso: string): Bitacora {
  return new Bitacora(paso, `data/evidencia/${conector}/${new Date().toISOString().replace(/[:.]/g, '-')}-${paso}`);
}

export async function lanzarNavegador(): Promise<Browser> {
  const ejecutable = process.env.BROWSER_PATH?.trim();
  if (ejecutable) return chromium.launch({ executablePath: ejecutable, headless: true });
  try {
    return await chromium.launch({ channel: 'msedge', headless: true });
  } catch {
    return chromium.launch({ headless: true });
  }
}

export async function asegurarSinCaptcha(page: Page, bit: Bitacora): Promise<void> {
  const captcha = page.locator(SELECTOR_CAPTCHA).first();
  if (await captcha.isVisible().catch(() => false)) {
    await bit.captura(page, 'captcha-detectado');
    bit.log('CAPTCHA', 'desafío humano detectado — se deriva a intervención, no se resuelve');
    throw new ErrorIntervencionHumana('CAPTCHA_DETECTADO');
  }
}

export function extraerUuid(contenido: string): string | undefined {
  return contenido.match(RE_UUID)?.[0];
}
