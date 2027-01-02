/**
 * Conector Soltec (BROWSER) — candidato de M2. Implementado contra el flujo
 * observado pero AÚN NO VALIDADO de extremo a extremo contra el portal real:
 * lo único validado por suites es la maquinaria común, contra el simulado
 * (test/aceptacion/soltec-mock.spec.ts). La corrida real es aparte
 * (npm run real:soltec, opt-in, ticket controlado).
 *
 * Proveedor de facturación de Farmacias Similares (facturasoltec.com). El
 * flujo se reconstruyó con el observador el 31-dic-2026 (docs/hallazgos/
 * soltec-similares.md): formularios de página completa POST→303
 * (validaFacturaEnLinea → validaDatosTicketPruebas → formulario fiscal →
 * guardaDatosTicket → edición → actualizaDatosTicket → pantalla final con
 * UUID). Modalidad navegador porque las respuestas son HTML y la sesión
 * vive en cookies: el navegador las maneja sin reimplementarlas.
 *
 * Seguridad (§5.3, §9.4): sin resolución de CAPTCHA (un desafío deriva a
 * AWAITING_HUMAN); evidencia por corrida y por paso en data/evidencia/
 * soltec/ (fuera de Git: PII); valores sensibles fuera de la bitácora.
 *
 * Versión 0.9.0: los selectores provienen de los cuerpos POST observados
 * (los nombres de input de un formulario de página completa viajan 1:1 en
 * el POST). La PRIMERA corrida contra el portal real es de captura: si un
 * selector no coincide, la bitácora lo delimita y se ajusta sin adivinar.
 *
 * Registro: solo se activa con SOLTEC_HABILITADO=1 (o soltecUrl explícita
 * en pruebas) — nunca por accidente contra el portal real.
 */
import { readFile } from 'node:fs/promises';
import { type Browser, type Page } from 'playwright';
import { ErrorTransitorio } from '../../nucleo/errores';
import {
  TIMEOUT_NAVEGACION_MS, TIMEOUT_PASO_MS, Bitacora, nuevaBitacora, lanzarNavegador,
  asegurarSinCaptcha, extraerUuid,
} from '../evidencia';
import type { ConectorDescriptor } from '../../nucleo/modelo';
import type {
  Conector, ContextoEjecucion, ResultadoConsulta, ResultadoEmision, ResultadoVerificacion,
} from '../contrato';

const FORMA_PAGO_DEFECTO = '01';

export const DESCRIPTOR_SOLTEC: ConectorDescriptor = {
  id: 'soltec',
  proveedor: 'SOLTEC',
  comercio: 'farmacias-similares',
  metodo: 'BROWSER',
  version: '0.9.0',
  camposRequeridos: ['folio', 'estacion', 'total'],
  politicaSesion: 'COMPARTIDA',
  limiteConcurrencia: 1,
  habilitado: false,
  notas:
    'Candidato de M2, sin validar aún contra el portal real. folio=código de barras, ' +
    'estacion=ClaveSimi (tienda). Opt-in: SOLTEC_HABILITADO=1 (+ SOLTEC_PORTAL_URL, ' +
    'BROWSER_PATH). Primera corrida real = corrida de captura (docs/hallazgos/soltec-similares.md).',
};

export interface ConfigSoltec {
  baseUrl?: string;
}

async function enviarFormulario(page: Page): Promise<void> {
  const botones = page.locator('button[type="submit"], input[type="submit"]');
  if (await botones.count() > 0) {
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: TIMEOUT_PASO_MS }).catch(() => undefined),
      botones.first().click(),
    ]);
  } else {
    await page.keyboard.press('Enter');
    await page.waitForLoadState('domcontentloaded').catch(() => undefined);
  }
}

/**
 * Selecciona una opción de catálogo por valor (p. ej. 605, S01) con espera:
 * el portal carga régimen/usos por RFC (getRegimenFiscal/getUsosCfdi) y el
 * catálogo puede tardar en poblarse. Respaldo por texto de la opción si el
 * valor interno no es el código.
 */
async function seleccionarOpcion(page: Page, selector: string, valor: string): Promise<void> {
  await page.waitForSelector(selector, { state: 'visible', timeout: TIMEOUT_PASO_MS });
  for (let intento = 0; intento < 20; intento++) {
    try {
      await page.selectOption(selector, valor);
      return;
    } catch {
      /* el valor aún no está en el catálogo */
    }
    const opcion = page.locator(`${selector} option`, { hasText: new RegExp(`(^|\\b)${valor}\\b`) }).first();
    const valorInterno = await opcion.getAttribute('value').catch(() => null);
    if (valorInterno) {
      await page.selectOption(selector, valorInterno);
      return;
    }
    await page.waitForTimeout(500);
  }
  throw new ErrorTransitorio(`OPCION_NO_DISPONIBLE:${selector}=${valor}`);
}

type Pantalla = 'FORMULARIO' | 'YA_FACTURADO' | 'NO_ENCONTRADO';

interface Flujo {
  browser: Browser;
  page: Page;
  pantalla: Pantalla;
  uuid?: string;
}

/**
 * Abre el portal y recorre la validación (pantalla de tienda → código de
 * barras) hasta el veredicto: formulario fiscal (ticket válido), pantalla
 * final (ticket ya facturado — reanudabilidad nativa por idDatosTicket) o
 * error (ticket no reconocido). NUNCA emite: la emisión es exclusiva de
 * emitir().
 */
async function abrirFlujo(base: string, ctx: ContextoEjecucion, bit: Bitacora): Promise<Flujo> {
  const browser = await lanzarNavegador();
  const page = await browser.newPage();
  bit.log('INICIO', `portal=${base}`);
  try {
    await page.goto(base, { waitUntil: 'domcontentloaded', timeout: TIMEOUT_NAVEGACION_MS });
    await bit.captura(page, '01-inicio');
    await asegurarSinCaptcha(page, bit);

    // Pantalla de tienda: ClaveSimi (+ código de barras si ya aparece aquí)
    await page.waitForSelector('input[name="ClaveSimi"]', { state: 'visible', timeout: TIMEOUT_PASO_MS });
    await page.fill('input[name="ClaveSimi"]', ctx.ticket.estacion);
    const codigoT1 = page.locator('input[name="codigoBarras"]');
    if (await codigoT1.isVisible().catch(() => false)) await codigoT1.fill(ctx.ticket.folio);
    await bit.captura(page, '02-tienda');
    await enviarFormulario(page);

    // Pantalla del código de barras (si el portal lo pide aparte)
    const codigoT2 = page.locator('input[name="codigoBarras"]');
    const fiscal = page.locator('input[name="rfc"]');
    if (await codigoT2.isVisible().catch(() => false) && !(await fiscal.isVisible().catch(() => false))) {
      await codigoT2.fill(ctx.ticket.folio);
      await bit.captura(page, '03-codigo');
      await enviarFormulario(page);
    }

    // Veredicto de la validación
    await page
      .waitForSelector(
        'input[name="rfc"], .errorMessage, [class*="error" i], a[href*="descarga"], a[href*="xml"], a[href*="pdf"]',
        { timeout: TIMEOUT_PASO_MS },
      )
      .catch(() => undefined);
    await bit.captura(page, '04-veredicto');
    await asegurarSinCaptcha(page, bit);
    const contenido = await page.content();
    const uuid = extraerUuid(contenido);
    if (uuid && /ya\s+(?:ha\s+sido\s+)?facturado|folio\s+fiscal|descarg/i.test(contenido)) {
      bit.log('VALIDACION', 'ticket ya facturado — pantalla final alcanzada');
      return { browser, page, pantalla: 'YA_FACTURADO', uuid };
    }
    if (await fiscal.isVisible().catch(() => false)) {
      bit.log('VALIDACION', 'ticket válido — formulario fiscal desplegado');
      return { browser, page, pantalla: 'FORMULARIO' };
    }
    bit.log('VALIDACION', `pantalla no reconocida (título="${await page.title()}") — se clasifica NO_ENCONTRADO`);
    return { browser, page, pantalla: 'NO_ENCONTRADO' };
  } catch (error) {
    await bit.captura(page, 'error-en-flujo');
    if (error instanceof ErrorTransitorio) throw error;
    throw new ErrorTransitorio(`PASO_FALLIDO:${error instanceof Error ? error.message : String(error)}`);
  }
}

async function llenarFormularioFiscal(page: Page, ctx: ContextoEjecucion, bit: Bitacora): Promise<void> {
  await page.waitForSelector('input[name="rfc"]', { state: 'visible', timeout: TIMEOUT_PASO_MS });
  await asegurarSinCaptcha(page, bit);
  await page.fill('input[name="rfc"]', ctx.receptor.rfc.toUpperCase());
  // El portal consulta régimen/usos por RFC: dar margen a que el catálogo pueble
  await page.waitForTimeout(1_200);
  await seleccionarOpcion(page, 'select[name="idRegimenFiscal"]', ctx.receptor.regimen);
  await seleccionarOpcion(page, 'select[name="claveCfdi"]', ctx.receptor.usoCfdi);
  await seleccionarOpcion(page, 'select[name="formaPago"]', FORMA_PAGO_DEFECTO);
  await page.fill('input[name="razonSocial"]', ctx.receptor.razonSocial);
  await page.fill('input[name="cp"]', ctx.receptor.cp);
  await page.fill('input[name="correo"]', ctx.receptor.email);
  bit.log('FORMULARIO', 'datos fiscales capturados (valores omitidos de la bitácora)');
}

/** Confirmación en la pantalla de edición → pantalla final → UUID. */
async function confirmarEmision(page: Page, bit: Bitacora): Promise<string | undefined> {
  const boton = page
    .locator('button:has-text("confirmar"), button:has-text("generar"), button:has-text("facturar"), input[type="submit"], button[type="submit"]')
    .first();
  await boton.waitFor({ state: 'visible', timeout: TIMEOUT_PASO_MS });
  await asegurarSinCaptcha(page, bit);
  await bit.captura(page, '05-edicion');
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: TIMEOUT_PASO_MS }).catch(() => undefined),
    boton.click(),
  ]);
  let uuid: string | undefined;
  for (let intento = 0; intento < 40; intento++) {
    uuid = extraerUuid(await page.content());
    if (uuid) break;
    await page.waitForTimeout(500);
  }
  await bit.captura(page, '06-final');
  return uuid;
}

/** Descarga un documento de la pantalla final: href directo y, si no, clic+descarga. */
async function descargarDocumento(page: Page, uuid: string, tipo: 'xml' | 'pdf', bit: Bitacora): Promise<Buffer> {
  const enlace = page.locator(`a[href*="${tipo}"]`).first();
  if (await enlace.count() === 0) {
    await bit.captura(page, `sin-enlace-${tipo}`);
    throw new ErrorTransitorio(`DESCARGA_NO_LOCALIZADA:${tipo}`);
  }
  const href = await enlace.getAttribute('href');
  if (href) {
    const url = new URL(href, page.url()).href;
    const respuesta = await page.context().request.get(url, { timeout: TIMEOUT_PASO_MS });
    if (respuesta.ok()) {
      const cuerpo = Buffer.from(await respuesta.body());
      if (cuerpo.length > 0) {
        bit.log('DESCARGA_OK', `${tipo}=${cuerpo.length}B uuid=${uuid}`);
        return cuerpo;
      }
    }
    bit.log('AVISO', `descarga por href no satisfactoria (${respuesta.status()}); se intenta clic directo`);
  }
  const descarga = await Promise.all([page.waitForEvent('download', { timeout: TIMEOUT_PASO_MS }), enlace.click()])
    .then(([d]) => d)
    .catch(() => null);
  const ruta = await descarga?.path();
  if (!ruta) throw new ErrorTransitorio(`DESCARGA_FALLIDA:${tipo}`);
  return readFile(ruta);
}

export function crearConectorSoltec(cfg: ConfigSoltec = {}): Conector {
  const base = (cfg.baseUrl ?? process.env.SOLTEC_PORTAL_URL ?? 'https://facturasoltec.com').replace(/\/+$/, '');
  return {
    descriptor: { ...DESCRIPTOR_SOLTEC, habilitado: true },

    async verificarTicket(ctx: ContextoEjecucion): Promise<ResultadoVerificacion> {
      const bit = nuevaBitacora('soltec', 'verificar');
      try {
        const { browser, page, pantalla, uuid } = await abrirFlujo(base, ctx, bit);
        try {
          await bit.captura(page, 'veredicto');
          if (pantalla === 'FORMULARIO') return { estado: 'VALIDO', mensaje: 'ticket validado, formulario fiscal desplegado' };
          if (pantalla === 'YA_FACTURADO') {
            return { estado: 'YA_FACTURADO', uuid, mensaje: 'el ticket ya tiene CFDI (pantalla final)' };
          }
          return { estado: 'NO_ENCONTRADO', mensaje: 'el ticket no pasó la validación inicial (ver evidencia)' };
        } finally {
          await browser.close();
        }
      } finally {
        bit.cerrar();
      }
    },

    async emitir(ctx: ContextoEjecucion): Promise<ResultadoEmision> {
      const bit = nuevaBitacora('soltec', 'emitir');
      try {
        const { browser, page, pantalla, uuid } = await abrirFlujo(base, ctx, bit);
        try {
          if (pantalla === 'YA_FACTURADO') {
            return uuid
              ? { resultado: 'YA_FACTURADO', uuid }
              : { resultado: 'INCIERTO', detalle: 'pantalla de ya-facturado sin UUID localizable' };
          }
          if (pantalla === 'NO_ENCONTRADO') {
            return { resultado: 'NO_RECONOCIDO', detalle: 'la validación inicial rechazó el ticket tras admitirlo' };
          }
          await llenarFormularioFiscal(page, ctx, bit);
          await bit.captura(page, '04-formulario-lleno');
          await enviarFormulario(page); // guardaDatosTicket → edición
          const uuidNuevo = await confirmarEmision(page, bit);
          if (!uuidNuevo) {
            return { resultado: 'INCIERTO', detalle: 'pantalla final sin UUID localizable — revisar evidencia' };
          }
          bit.log('EMITIDO', `uuid=${uuidNuevo}`);
          return { resultado: 'EMITIDO', uuid: uuidNuevo };
        } finally {
          await browser.close();
        }
      } finally {
        bit.cerrar();
      }
    },

    async consultarEmision(ctx: ContextoEjecucion): Promise<ResultadoConsulta> {
      const bit = nuevaBitacora('soltec', 'consultar');
      try {
        const { browser, page, pantalla, uuid } = await abrirFlujo(base, ctx, bit);
        try {
          await bit.captura(page, 'consulta');
          if (pantalla === 'YA_FACTURADO') return { encontrado: true, uuid };
          return { encontrado: false };
        } finally {
          await browser.close();
        }
      } finally {
        bit.cerrar();
      }
    },

    async recuperarXml(ctx: ContextoEjecucion, uuid: string): Promise<Buffer> {
      const bit = nuevaBitacora('soltec', 'xml');
      try {
        const { browser, page, pantalla } = await abrirFlujo(base, ctx, bit);
        try {
          if (pantalla !== 'YA_FACTURADO') throw new ErrorTransitorio('PANTALLA_FINAL_NO_ALCANZADA:xml');
          return await descargarDocumento(page, uuid, 'xml', bit);
        } finally {
          await browser.close();
        }
      } finally {
        bit.cerrar();
      }
    },

    async recuperarPdf(ctx: ContextoEjecucion, uuid: string): Promise<Buffer> {
      const bit = nuevaBitacora('soltec', 'pdf');
      try {
        const { browser, page, pantalla } = await abrirFlujo(base, ctx, bit);
        try {
          if (pantalla !== 'YA_FACTURADO') throw new ErrorTransitorio('PANTALLA_FINAL_NO_ALCANZADA:pdf');
          return await descargarDocumento(page, uuid, 'pdf', bit);
        } finally {
          await browser.close();
        }
      } finally {
        bit.cerrar();
      }
    },
  };
}
