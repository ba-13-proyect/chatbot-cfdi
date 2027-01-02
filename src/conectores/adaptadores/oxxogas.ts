/**
 * Conector OXXO Gas (BROWSER) — gasolineras, DEMANDA REAL. Adaptación del
 * patrón de oxxoGasConnector.ts del donante KlientIA: la página pública
 * https://facturacion.oxxogas.com/imprimir entrega la factura consultando
 * RFC + folio + total del ticket (sin sesión ni credenciales).
 *
 * Portal de UN SOLO ACTO: la consulta con RFC/folio/total devuelve los
 * documentos (la emisión ocurre en el lado del comercio la primera vez).
 * Por eso verificar/consultar/emitir comparten la misma interacción y la
 * clasificación se decide por lo que responde: error visible (.alert) →
 * NO_ENCONTRADO; descarga con UUID → factura disponible.
 *
 * RFC emisor del catálogo: SGM950714DC2 (Servicios Gasolineros de México).
 * Validado SOLO contra el simulado (test/portal-mock/oxxogas.ts); la
 * primera corrida real es de captura (ticket de gasolina controlado).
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

export const DESCRIPTOR_OXXOGAS: ConectorDescriptor = {
  id: 'oxxogas',
  proveedor: 'OXXOGAS',
  comercio: 'oxxogas',
  metodo: 'BROWSER',
  version: '0.9.0',
  camposRequeridos: ['folio', 'total'],
  politicaSesion: 'COMPARTIDA',
  limiteConcurrencia: 1,
  habilitado: false,
  emisorRfc: 'SGM950714DC2',
  notas:
    'Página pública /imprimir (RFC+folio+total, sin credenciales). Gasolineras — demanda real. ' +
    'Validado solo contra simulado; primera corrida real = captura. Opt-in: OXXOGAS_HABILITADO=1.',
};

export interface ConfigOxxoGas {
  baseUrl?: string;
}

interface ResultadoConsultaPortal {
  browser: Browser;
  page: Page;
  /** XML descargado (con UUID) o undefined si el portal reportó error. */
  xml?: string;
  uuid?: string;
}

/**
 * Una interacción del portal: abre /imprimir, llena RFC/folio/total,
 * descarga XML (y PDF opcional) por los radios de selección. La primera
 * descarga define el veredicto; el error visible (.alert) → no encontrado.
 */
async function consultarPortal(
  base: string,
  ctx: ContextoEjecucion,
  bit: Bitacora,
  descargarPdf = false,
): Promise<ResultadoConsultaPortal> {
  const browser = await lanzarNavegador();
  const page = await browser.newPage();
  bit.log('INICIO', `portal=${base}/imprimir folio=${ctx.ticket.folio}`);
  let xml: string | undefined;
  let pdf: Buffer | undefined;
  const alDescargar = (d: import('playwright').Download): void => {
    void (async () => {
      const nombre = d.suggestedFilename();
      const ruta = await d.path();
      if (ruta && nombre.toLowerCase().endsWith('.xml')) xml = await readFile(ruta, 'utf8');
      if (ruta && nombre.toLowerCase().endsWith('.pdf')) pdf = await readFile(ruta);
    })().catch(() => undefined);
  };
  page.on('download', alDescargar);
  try {
    await page.goto(`${base}/imprimir`, { waitUntil: 'domcontentloaded', timeout: TIMEOUT_NAVEGACION_MS });
    await page.waitForSelector('#rfc', { state: 'visible', timeout: TIMEOUT_PASO_MS });
    await asegurarSinCaptcha(page, bit);
    await page.fill('#rfc', ctx.receptor.rfc.toUpperCase());
    await page.fill('#folio', ctx.ticket.folio.replace(/\D/g, ''));
    await page.fill('#total', ctx.ticket.total.toFixed(2));
    await bit.captura(page, '01-consulta');

    // 1) XML (define el veredicto: lleva el UUID)
    if (await page.locator('#archivo_xml').isVisible().catch(() => false)) {
      await page.check('#archivo_xml');
    }
    await page.click('#descargar_documento');
    await bit.captura(page, '02-descarga-xml');
    // esperar la descarga (el evento escribe xml de forma asíncrona)
    for (let i = 0; i < 40 && !xml; i++) await page.waitForTimeout(500);

    if (xml && descargarPdf && (await page.locator('#archivo_pdf').isVisible().catch(() => false))) {
      await page.check('#archivo_pdf');
      await page.click('#descargar_documento');
      for (let i = 0; i < 40 && !pdf; i++) await page.waitForTimeout(500);
      await bit.captura(page, '03-descarga-pdf');
    }

    const error = await page
      .locator('.alert, .error, .toast, [class*="errorMessage"]')
      .first()
      .textContent()
      .catch(() => null);
    if (error?.trim()) {
      bit.log('PORTAL_ERROR', error.trim().slice(0, 200));
      return { browser, page };
    }
    if (!xml) {
      bit.log('AVISO', 'sin XML y sin mensaje de error visible — veredicto no concluyente');
    }
    return { browser, page, xml, uuid: xml ? extraerUuid(xml) : undefined };
  } catch (error) {
    await bit.captura(page, 'error-en-flujo');
    if (error instanceof ErrorTransitorio) throw error;
    throw new ErrorTransitorio(`PASO_FALLIDO:${error instanceof Error ? error.message : String(error)}`);
  }
}

export function crearConectorOxxoGas(cfg: ConfigOxxoGas = {}): Conector {
  const base = (cfg.baseUrl ?? process.env.OXXOGAS_PORTAL_URL ?? 'https://facturacion.oxxogas.com').replace(/\/+$/, '');
  return {
    descriptor: { ...DESCRIPTOR_OXXOGAS, habilitado: true },

    async verificarTicket(ctx: ContextoEjecucion): Promise<ResultadoVerificacion> {
      const bit = nuevaBitacora('oxxogas', 'verificar');
      try {
        const { browser, xml, uuid } = await consultarPortal(base, ctx, bit);
        try {
          if (xml && uuid) return { estado: 'YA_FACTURADO', uuid, mensaje: 'factura disponible en la consulta pública' };
          if (xml) return { estado: 'VALIDO', mensaje: 'documento disponible sin UUID localizable' };
          return { estado: 'NO_ENCONTRADO', mensaje: 'el portal no encontró el folio/total (ver evidencia)' };
        } finally {
          await browser.close();
        }
      } finally {
        bit.cerrar();
      }
    },

    async emitir(ctx: ContextoEjecucion): Promise<ResultadoEmision> {
      const bit = nuevaBitacora('oxxogas', 'emitir');
      try {
        const { browser, xml, uuid } = await consultarPortal(base, ctx, bit, true);
        try {
          if (xml && uuid) return { resultado: 'EMITIDO', uuid };
          if (xml) return { resultado: 'INCIERTO', detalle: 'XML descargado sin UUID localizable' };
          return { resultado: 'NO_RECONOCIDO', detalle: 'el portal no entregó documento (ver evidencia)' };
        } finally {
          await browser.close();
        }
      } finally {
        bit.cerrar();
      }
    },

    async consultarEmision(ctx: ContextoEjecucion): Promise<ResultadoConsulta> {
      const bit = nuevaBitacora('oxxogas', 'consultar');
      try {
        const { browser, xml, uuid } = await consultarPortal(base, ctx, bit);
        try {
          return xml ? { encontrado: true, uuid } : { encontrado: false };
        } finally {
          await browser.close();
        }
      } finally {
        bit.cerrar();
      }
    },

    async recuperarXml(ctx: ContextoEjecucion, _uuid: string): Promise<Buffer> {
      const bit = nuevaBitacora('oxxogas', 'xml');
      try {
        const { browser, xml } = await consultarPortal(base, ctx, bit);
        try {
          if (!xml) throw new ErrorTransitorio('XML_NO_DESCARGADO');
          return Buffer.from(xml, 'utf8');
        } finally {
          await browser.close();
        }
      } finally {
        bit.cerrar();
      }
    },

    async recuperarPdf(ctx: ContextoEjecucion, _uuid: string): Promise<Buffer> {
      const bit = nuevaBitacora('oxxogas', 'pdf');
      try {
        const { browser, page } = await consultarPortal(base, ctx, bit, true);
        try {
          // consultarPortal con descargarPdf ya dejó el PDF en disco temporal;
          // se repite la interacción limpia para obtenerlo como buffer
          const pdf = await descargarPdfDirecto(page, bit);
          if (!pdf) throw new ErrorTransitorio('PDF_NO_DESCARGADO');
          return pdf;
        } finally {
          await browser.close();
        }
      } finally {
        bit.cerrar();
      }
    },
  };
}

/** Segunda interacción de la misma página (ya abierta) para el PDF. */
async function descargarPdfDirecto(page: Page, bit: Bitacora): Promise<Buffer | undefined> {
  let pdf: Buffer | undefined;
  page.on('download', (d) => {
    void (async () => {
      const ruta = await d.path();
      if (ruta && d.suggestedFilename().toLowerCase().endsWith('.pdf')) pdf = await readFile(ruta);
    })().catch(() => undefined);
  });
  if (await page.locator('#archivo_pdf').isVisible().catch(() => false)) {
    await page.check('#archivo_pdf');
    await page.click('#descargar_documento');
  }
  for (let i = 0; i < 40 && !pdf; i++) await page.waitForTimeout(500);
  await bit.captura(page, 'pdf-obtenido');
  return pdf;
}
