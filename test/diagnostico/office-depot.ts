import { createInterface } from 'node:readline/promises';
import { createWriteStream, mkdirSync, readFileSync, writeFileSync, type WriteStream } from 'node:fs';
import { stdin, stdout } from 'node:process';
import { join, resolve } from 'node:path';
import { chromium, type Page, type Request, type Response } from 'playwright';

const PORTAL_HOST = 'facturacion.officedepot.com.mx';
const DATA_FILE = process.env.OFFICE_DEPOT_TEST_DATA ?? 'data/office-depot-test.json';
const ERROR_SELECTOR = [
  '[role="alert"]',
  '[aria-live="assertive"]',
  'mat-error',
  '.mat-mdc-snack-bar-label',
  '.mat-snack-bar-container',
  '[class*="errorMessage"]',
  '[class*="error-message"]',
].join(',');

interface Resumen {
  erroresConsola: number;
  erroresPagina: number;
  solicitudesFallidas: number;
  respuestasHttpError: number;
  erroresInterfaz: number;
  telemetria: number;
  telemetriaInterna: number;
}

interface DatosPrueba {
  portalUrl: string;
  ticket: {
    folio: string;
    fecha: string;
    subtotal: number;
    iva: number;
    total: number;
    articulos: number;
  };
  receptor: {
    rfc: string;
    razonSocial: string;
    cp: string;
    regimen: string;
    usoCfdi: string;
    email: string;
  };
}

function hora(): string {
  return new Date().toLocaleTimeString('es-MX', { hour12: false });
}

function urlSegura(valor: string): string {
  try {
    const url = new URL(valor);
    return `${url.origin}${url.pathname}`;
  } catch {
    return '[URL no disponible]';
  }
}

function limpiar(valor: string, limite = 500): string {
  return valor
    .replace(/https?:\/\/[^\s"'<>]+/gi, (url) => urlSegura(url))
    .replace(/\b[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}\b/gi, '[RFC oculto]')
    .replace(/\b[\w.+-]+@[\w.-]+\.[A-Z]{2,}\b/gi, '[correo oculto]')
    .replace(/\b\d{12,}\b/g, '[número oculto]')
    .replace(/\b[A-Za-z0-9_-]{28,}\b/g, '[token oculto]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limite);
}

let registroJsonl: WriteStream | null = null;
let dirEvidencia = '';

function log(etapa: string, mensaje: string, limite = 500): void {
  const limpio = limpiar(mensaje, limite);
  console.log(`[${hora()}] [${etapa}] ${limpio}`);
  if (registroJsonl) {
    registroJsonl.write(`${JSON.stringify({ ts: new Date().toISOString(), etapa, mensaje: limpio })}\n`);
  }
}

/** Captura de pantalla de evidencia por etapa (Portal Intelligence, §10.3). */
async function captura(pagina: Page, nombre: string): Promise<void> {
  if (!dirEvidencia) return;
  try {
    await pagina.screenshot({ path: join(dirEvidencia, `${nombre}.png`) });
    log('CAPTURA_OK', nombre);
  } catch (error) {
    log('CAPTURA_FALLO', `${nombre}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Censo de campos visibles del formulario: registra tag + atributos
 * (formcontrolname/name/id/placeholder) de cada control visible. Revela la
 * estructura real de pantallas que aún no automatizamos (p. ej. el campo
 * ITU de la pantalla inicial) sin exponer valores.
 */
async function censoDeCampos(pagina: Page, etapa: string): Promise<void> {
  try {
    const campos = await pagina.evaluate(() => {
      const visibles = (selector: string) =>
        Array.from(document.querySelectorAll(selector))
          .filter((el) => {
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          })
          .slice(0, 15)
          .map((el) => {
            const e = el as HTMLElement;
            const partes = [e.tagName.toLowerCase()];
            for (const atributo of ['formcontrolname', 'name', 'id', 'placeholder', 'type']) {
              const valor = e.getAttribute(atributo);
              if (valor) partes.push(`${atributo}="${valor}"`);
            }
            return partes.join(' ');
          });
      return [...visibles('input, select, textarea, mat-select')];
    });
    if (campos.length === 0) {
      log(etapa, 'sin campos visibles');
      return;
    }
    for (let i = 0; i < campos.length; i += 5) {
      log(etapa, `[${i + 1}-${Math.min(i + 5, campos.length)}/${campos.length}] ${campos.slice(i, i + 5).join('  ||  ')}`, 1200);
    }
  } catch (error) {
    log('CENSO_FALLO', error instanceof Error ? error.message : String(error));
  }
}

/**
 * Clasifica una llamada por etapa del flujo. Solo el dominio del portal
 * aporta señal: la telemetría de terceros (analytics, píxeles, session
 * replay) se cuenta aparte. Se clasifica SOLO por ruta: el propio dominio
 * ("facturacion.officedepot.com.mx") contiene "factur" y marcaba TODO como
 * FACTURACION; la telemetría interna (Cloudflare RUM, gmetrics) se filtra.
 */
function clasificarApi(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'API_PORTAL';
  }
  if (u.hostname.toLowerCase() !== PORTAL_HOST) return 'TELEMETRIA';
  const ruta = `${u.pathname}${u.search}`.toLowerCase();
  if (/^\/cdn-cgi\/|^\/gmetrics\/|telemetry|analytics/.test(ruta)) return 'TELEMETRIA_INTERNA';
  if (/captcha|turnstile/.test(ruta)) return 'CAPTCHA';
  if (/ticket|itu|order/.test(ruta)) return 'VALIDACION_TICKET';
  if (/rfc|client|fiscal/.test(ruta)) return 'VALIDACION_RECEPTOR';
  if (/emit|invoice|factur/.test(ruta)) return 'FACTURACION';
  if (/xml/.test(ruta)) return 'DESCARGA_XML';
  if (/pdf/.test(ruta)) return 'DESCARGA_PDF';
  return 'API_PORTAL';
}

/** Cuerpo de POST saneado: revela el esquema de la API sin exponer datos.
 *  Los valores de campos sensibles se enmascaran POR NOMBRE DE CLAVE. */
function cuerpoSanitizado(request: Request): string {
  if (request.method() === 'GET') return '';
  const datos = request.postData();
  if (!datos) return '';
  const sensible = datos.replace(
    /\b((?:razonSocial|razon[_-]?social|nombre|nombreCompleto|correo|e-?mail|rfc|curp|cp|codigoPostal|zipCode|telefono)[^=&]*=)([^&\s"']*)/gi,
    '$1[oculto]'
  );
  return ` cuerpo=${limpiar(sensible).slice(0, 220)}`;
}

/** Errores de navegación que no son fallos del portal: ruido del monitor. */
function esRuidoDeNavegacion(error: unknown): boolean {
  const mensaje = error instanceof Error ? error.message : String(error);
  return /Execution context was destroyed|Target closed|has been closed|Navigation/i.test(mensaje);
}

function apiUrl(request: Request): string {
  return `${request.method()} ${urlSegura(request.url())}`;
}

async function abrirNavegador() {
  const ejecutable = process.env.OFFICE_DEPOT_BROWSER_PATH?.trim();
  if (ejecutable) {
    return chromium.launch({ executablePath: ejecutable, headless: false });
  }

  try {
    return await chromium.launch({ channel: 'msedge', headless: false });
  } catch (edgeError) {
    try {
      return await chromium.launch({ headless: false });
    } catch (chromiumError) {
      const detalleEdge = edgeError instanceof Error ? edgeError.message : String(edgeError);
      const detalleChromium = chromiumError instanceof Error ? chromiumError.message : String(chromiumError);
      throw new Error(
        `No se pudo iniciar Edge ni Chromium. Instala el navegador con "npx playwright install chromium". ` +
        `Edge: ${detalleEdge}; Chromium: ${detalleChromium}`
      );
    }
  }
}

async function capturarErroresInterfaz(page: Page, vistos: Set<string>, resumen: Resumen): Promise<void> {
  const textos = await page.locator(ERROR_SELECTOR).allTextContents();
  for (const texto of textos) {
    const limpio = limpiar(texto);
    if (limpio && !vistos.has(limpio)) {
      vistos.add(limpio);
      resumen.erroresInterfaz += 1;
      log('ERROR_UI', limpio);
    }
  }
}

async function localizarCampo(page: Page, selectores: string[], etiqueta: RegExp) {
  for (const selector of selectores) {
    const campo = page.locator(selector).first();
    if (await campo.count() > 0 && await campo.isVisible()) return campo;
  }
  const porEtiqueta = page.getByLabel(etiqueta).first();
  if (await porEtiqueta.count() > 0 && await porEtiqueta.isVisible()) return porEtiqueta;
  return null;
}

async function llenarTexto(
  page: Page,
  nombre: string,
  valor: string,
  selectores: string[],
  etiqueta: RegExp
): Promise<boolean> {
  if (!valor) {
    log('DATO_PENDIENTE', `${nombre}: falta el valor en el JSON`);
    return false;
  }
  const campo = await localizarCampo(page, selectores, etiqueta);
  if (!campo) {
    log('CAMPO_NO_ENCONTRADO', `${nombre}: no se encontró un control visible`);
    return false;
  }
  await campo.fill(valor);
  await campo.press('Tab');
  log('CAMPO_OK', `${nombre}: capturado desde el JSON`);
  return true;
}

async function seleccionarCatalogo(
  page: Page,
  nombre: string,
  valor: string,
  selectores: string[],
  etiqueta: RegExp
): Promise<boolean> {
  const campo = await localizarCampo(page, selectores, etiqueta);
  if (!campo) {
    log('CAMPO_NO_ENCONTRADO', `${nombre}: no se encontró un control visible`);
    return false;
  }
  // El texto de la opción puede ser "605 - Sueldos…" o "Sueldos y Salarios (605)":
  // primero exigir que empiece con el código; si no, que lo contenga.
  const coincide = (texto: string) =>
    new RegExp(`^\\s*${valor}\\b`).test(texto) || new RegExp(`\\b${valor}\\b`).test(texto);

  if (await campo.evaluate((element) => element.tagName.toLowerCase() === 'select')) {
    const opciones = await campo.locator('option').allTextContents();
    const textoOpcion = opciones.find(coincide);
    if (!textoOpcion) {
      log('OPCION_NO_ENCONTRADA', `${nombre}: la opción ${valor} no está entre las ${opciones.length} del catálogo: ${opciones.slice(0, 12).join(' | ') || '(catálogo vacío)'}`, 1200);
      return false;
    }
    await campo.selectOption({ label: textoOpcion });
  } else {
    await campo.click();
    // Esperar a que el panel exponga ALGUNA opción (overlay de Material u otro dropdown).
    try {
      await page.getByRole('option').first().waitFor({ state: 'visible', timeout: 8000 });
    } catch {
      // sin opciones visibles, se reporta abajo con captura de evidencia
    }
    const opciones = await page.getByRole('option').allTextContents();
    const textoObjetivo = opciones.find((t) => coincide(t.trim()));
    if (!textoObjetivo) {
      const visibles = opciones.slice(0, 12).map((t) => t.trim()).filter(Boolean).join(' | ');
      log(
        'OPCION_NO_ENCONTRADA',
        `${nombre}: la opción ${valor} no aparece${visibles ? `; opciones visibles: ${visibles}` : '; el panel no abrió o sus opciones no exponen role="option"'}`,
        1200
      );
      await captura(page, `opcion-faltante-${nombre.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`);
      return false;
    }
    const opcion = page.getByRole('option').filter({ hasText: textoObjetivo }).first();
    await opcion.click();
  }
  log('CAMPO_OK', `${nombre}: seleccionado ${valor}`);
  return true;
}

async function cargarDatosEnFormulario(page: Page, datos: DatosPrueba): Promise<void> {
  log('ETAPA_3', 'esperando el formulario fiscal después de cargar el ticket');
  // Flujo observado del portal: pantalla de ITU + CAPTCHA → validateItu →
  // solo entonces aparece el formulario fiscal (RFC, …). Si un humano está
  // resolviendo la pantalla inicial, la espera tarda minutos: hasta 5 min
  // con reporte de progreso, sin abortar.
  const SELECTOR_RFC = 'input[formcontrolname="rfc"], input[name="rfc"]';
  const inicio = Date.now();
  let ultimoAviso = 0;
  for (;;) {
    if (await page.locator(SELECTOR_RFC).first().isVisible().catch(() => false)) {
      log('ETAPA_3_OK', 'formulario detectado: campo RFC visible');
      break;
    }
    if (Date.now() - inicio > 300000) {
      log('FORMULARIO_NO_LISTO', 'el campo RFC no apareció en 5 min; revisa el mensaje visible del portal y las respuestas HTTP');
      return;
    }
    if (Date.now() - ultimoAviso > 30000) {
      ultimoAviso = Date.now();
      log('ETAPA_3', `esperando el formulario fiscal (${Math.round((Date.now() - inicio) / 1000)} s); si hay pantalla de ITU/CAPTCHA, resuélvela en el navegador`);
    }
    await page.waitForTimeout(500);
  }
  await censoDeCampos(page, 'CENSO_FORMULARIO');
  await captura(page, '02-formulario');

  await llenarTexto(page, 'RFC', datos.receptor.rfc, ['input[formcontrolname="rfc"]', 'input[name="rfc"]'], /rfc/i);
  await page.waitForTimeout(1800);

  if (datos.receptor.razonSocial) {
    await llenarTexto(
      page, 'Razón social', datos.receptor.razonSocial,
      ['input[formcontrolname="businessName"]', 'input[formcontrolname="razonSocial"]', 'input[name="businessName"]'],
      /raz[oó]n social|nombre/i
    );
  } else {
    log('DATO_PENDIENTE', 'Razón social: no se proporcionó; el portal podría autocompletarla al validar el RFC');
  }

  await llenarTexto(
    page, 'Código postal', datos.receptor.cp,
    ['input[formcontrolname="zipCode"]', 'input[name="zipCode"]'],
    /c[oó]digo postal|c\.?p\.?/i
  );

  await seleccionarCatalogo(
    page, 'Régimen fiscal', datos.receptor.regimen,
    ['mat-select[formcontrolname="fiscalRegime"]', 'select[formcontrolname="fiscalRegime"]'],
    /r[eé]gimen fiscal/i
  );
  await seleccionarCatalogo(
    page, 'Uso CFDI', datos.receptor.usoCfdi,
    ['mat-select[formcontrolname="cfdiUse"]', 'select[formcontrolname="cfdiUse"]'],
    /uso.*cfdi/i
  );
  await llenarTexto(
    page, 'Correo', datos.receptor.email,
    ['input[formcontrolname="email"]', 'input[type="email"]'],
    /correo|e-?mail/i
  );
}

async function main(): Promise<void> {
  const rutaDatos = resolve(DATA_FILE);
  let datos: DatosPrueba;
  try {
    datos = JSON.parse(readFileSync(rutaDatos, 'utf8')) as DatosPrueba;
  } catch (error) {
    throw new Error(
      `No se pudo leer ${rutaDatos}: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  if (Math.abs(datos.ticket.subtotal + datos.ticket.iva - datos.ticket.total) > 0.01) {
    throw new Error('Los importes del JSON no cuadran: subtotal + IVA debe ser igual al total.');
  }

  const url = new URL(datos.portalUrl);
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== PORTAL_HOST) {
    throw new Error(`URL no permitida: usa HTTPS en ${PORTAL_HOST}.`);
  }

  // Evidencia durable de la corrida (§10.3): registro JSONL + capturas + resumen.
  // data/ está excluida de Git: las capturas contienen datos personales y del ticket.
  dirEvidencia = `data/evidencia/office-depot/${new Date().toISOString().replace(/[:.]/g, '-')}`;
  mkdirSync(dirEvidencia, { recursive: true });
  registroJsonl = createWriteStream(join(dirEvidencia, 'diagnostico.jsonl'));

  const resumen: Resumen = {
    erroresConsola: 0,
    erroresPagina: 0,
    solicitudesFallidas: 0,
    respuestasHttpError: 0,
    erroresInterfaz: 0,
    telemetria: 0,
    telemetriaInterna: 0,
  };
  const eventosApi = new Map<string, number>();
  const mensajesInterfaz = new Set<string>();
  const navegador = await abrirNavegador();
  const pagina = await navegador.newPage();

  pagina.on('console', (mensaje) => {
    if (mensaje.type() === 'error' || mensaje.type() === 'warning') {
      const etapa = mensaje.type() === 'error' ? 'ERROR_CONSOLA' : 'AVISO_CONSOLA';
      if (mensaje.type() === 'error') resumen.erroresConsola += 1;
      log(etapa, mensaje.text());
    }
  });

  pagina.on('pageerror', (error) => {
    resumen.erroresPagina += 1;
    log('ERROR_JS', error.stack ?? error.message);
  });

  pagina.on('request', (request) => {
    if (request.resourceType() !== 'xhr' && request.resourceType() !== 'fetch') return;
    const etapa = clasificarApi(request.url());
    if (etapa === 'TELEMETRIA') {
      resumen.telemetria += 1;
      return; // píxeles y analytics de terceros: sin registro por línea
    }
    if (etapa === 'TELEMETRIA_INTERNA') {
      resumen.telemetriaInterna += 1;
      return; // Cloudflare RUM / gmetrics del propio dominio
    }
    const clave = `${etapa} ${apiUrl(request)}`;
    eventosApi.set(clave, (eventosApi.get(clave) ?? 0) + 1);
    log(etapa, `→ ${apiUrl(request)}${cuerpoSanitizado(request)}`);
  });

  pagina.on('requestfailed', (request) => {
    const clase = clasificarApi(request.url());
    if (clase === 'TELEMETRIA' || clase === 'TELEMETRIA_INTERNA') return;
    resumen.solicitudesFallidas += 1;
    log('ERROR_RED', `${request.resourceType()} ${apiUrl(request)}: ${request.failure()?.errorText ?? 'fallo sin detalle'}`);
  });

  pagina.on('response', (response: Response) => {
    const request = response.request();
    if (request.resourceType() !== 'xhr' && request.resourceType() !== 'fetch') return;
    const clase = clasificarApi(request.url());
    if (clase === 'TELEMETRIA' || clase === 'TELEMETRIA_INTERNA') return;
    if (response.status() >= 400) resumen.respuestasHttpError += 1;
    const etiqueta = response.status() >= 400 ? 'ERROR_HTTP' : clase;
    const prefijo = response.status() >= 400 ? 'falló' : 'respondió';
    log(etiqueta, `${prefijo} ${apiUrl(request)} → HTTP ${response.status()}`);
  });

  console.log('\nOffice Depot — prueba real con seguimiento por etapas');
  log('ETAPA_1', `JSON leído: ${rutaDatos}`);
  log('ETAPA_2', `ticket cargado: folio oculto; fecha=${datos.ticket.fecha}; artículos=${datos.ticket.articulos}; subtotal=${datos.ticket.subtotal.toFixed(2)}; IVA=${datos.ticket.iva.toFixed(2)}; total=${datos.ticket.total.toFixed(2)}`);
  log('ETAPA_2', `receptor cargado: RFC/régimen/CP/uso/correo (valores ocultos en logs)`);
  console.log('No se automatiza CAPTCHA ni el envío final del CFDI; el último clic queda bajo tu control.');
  log('INICIO', `portal=${PORTAL_HOST}; navegador=visible`);

  try {
    log('ETAPA_3', 'abriendo la URL QR');
    await pagina.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 45000 });
    log('ETAPA_3_OK', `página cargada; título="${await pagina.title()}"`);
    await captura(pagina, '01-portal');
    await censoDeCampos(pagina, 'CENSO_PANTALLA_INICIAL');
  } catch (error) {
    log('ETAPA_3_FALLO', error instanceof Error ? error.stack ?? error.message : String(error));
    await captura(pagina, '01-portal-error');
    await navegador.close();
    registroJsonl?.end();
    process.exitCode = 1;
    return;
  }

  try {
    await cargarDatosEnFormulario(pagina, datos);
    await captura(pagina, '03-datos-capturados');
  } catch (error) {
    log('ETAPA_4_FALLO', error instanceof Error ? error.stack ?? error.message : String(error));
    await captura(pagina, '03-datos-error');
  }

  log('ETAPA_5', 'formulario preparado hasta los campos localizados; revisa CAPTCHA, validaciones y datos en el navegador');
  const monitor = setInterval(() => {
    void capturarErroresInterfaz(pagina, mensajesInterfaz, resumen).catch((error: unknown) => {
      if (!pagina.isClosed() && !esRuidoDeNavegacion(error)) {
        log('ERROR_MONITOR_UI', error instanceof Error ? error.message : String(error));
      }
    });
  }, 750);

  const readline = createInterface({ input: stdin, output: stdout });
  try {
    await readline.question('\nRevisa los datos. Resuelve el CAPTCHA manualmente; si decides enviar, haz clic tú. Al terminar, vuelve aquí y presiona Enter.\n');
  } finally {
    readline.close();
    clearInterval(monitor);
    await capturarErroresInterfaz(pagina, mensajesInterfaz, resumen).catch((error: unknown) => {
      if (!esRuidoDeNavegacion(error)) {
        log('ERROR_MONITOR_UI', error instanceof Error ? error.message : String(error));
      }
    });
    await captura(pagina, '04-final');
    await navegador.close();
    registroJsonl?.end();
  }

  console.log('\nResumen de diagnóstico');
  console.log(`  Errores JS de página: ${resumen.erroresPagina}`);
  console.log(`  Errores de consola: ${resumen.erroresConsola}`);
  console.log(`  Solicitudes de red fallidas: ${resumen.solicitudesFallidas}`);
  console.log(`  Respuestas HTTP >= 400: ${resumen.respuestasHttpError}`);
  console.log(`  Mensajes de error visibles: ${resumen.erroresInterfaz}`);
  console.log(`  Telemetría de terceros (omitida): ${resumen.telemetria}`);
  console.log(`  Telemetría interna del portal (omitida): ${resumen.telemetriaInterna}`);
  console.log(`  Llamadas API del portal observadas: ${eventosApi.size}`);
  for (const [evento, cantidad] of eventosApi) {
    console.log(`  ${cantidad}× ${evento}`);
  }
  writeFileSync(
    join(dirEvidencia, 'resumen.json'),
    JSON.stringify(
      {
        generadoEn: new Date().toISOString(),
        portal: PORTAL_HOST,
        resumen,
        llamadasApi: Object.fromEntries(eventosApi),
      },
      null,
      2,
    ),
  );
  console.log(`\nEvidencia de esta corrida: ${dirEvidencia} (diagnostico.jsonl, capturas y resumen.json)`);
  console.log('Copia la salida completa para corregir la primera etapa fallida.');
}

main().catch((error: unknown) => {
  log('FATAL', error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
