/**
 * Observador genérico de portales de facturación (laboratorio, Portal
 * Intelligence §10). Para la PRIMERA corrida contra un portal desconocido
 * (p. ej. Soltec/Farmacias Similares): el humano opera el portal real con su ticket —
 * folio/ITU, CAPTCHA, formulario fiscal y, si decide emitir, el clic final —
 * mientras esta herramienta registra la evidencia completa:
 *
 *   · llamadas XHR/fetch Y navegaciones de documento (formularios de página
 *     completa) del propio portal, con cuerpo POST saneado — cubre tanto
 *     SPAs (Angular) como portales clásicos de formularios
 *   · censo de campos visibles con detección de cambios (estructura del
 *     formulario en cada pantalla, sin exponer valores)
 *   · consola, errores JS y errores visibles de interfaz
 *   · capturas periódicas + resumen por corrida (difibles entre corridas)
 *
 * Sin llenado de campos ni automatización: con esta evidencia se decide la
 * modalidad del conector (HTTP / navegador / correo) ANTES de escribir el
 * adaptador. data/ está excluida de Git: contiene datos personales.
 *
 * Uso:
 *   1. Crea data/portal-test.json (ver test/diagnostico/portal-test.ejemplo.json)
 *      con la URL del QR del ticket.
 *   2. npm run test:observador
 *   3. OPERA el portal normalmente (es el punto de la observación); al
 *      terminar, Enter aquí.
 */
import { createInterface } from 'node:readline/promises';
import { createWriteStream, mkdirSync, readFileSync, writeFileSync, type WriteStream } from 'node:fs';
import { stdin, stdout } from 'node:process';
import { join, resolve } from 'node:path';
import { chromium, type Page, type Request, type Response } from 'playwright';

const DATA_FILE = process.env.OBSERVADOR_DATA ?? 'data/portal-test.json';
const ERROR_SELECTOR = [
  '[role="alert"]',
  '[aria-live="assertive"]',
  'mat-error',
  '.mat-mdc-snack-bar-label',
  '.mat-snack-bar-container',
  '[class*="errorMessage"]',
  '[class*="error-message"]',
].join(',');
const CAPTURA_INTERVALO_MS = 20000;

interface Resumen {
  erroresConsola: number;
  erroresPagina: number;
  solicitudesFallidas: number;
  respuestasHttpError: number;
  erroresInterfaz: number;
  telemetria: number;
  telemetriaInterna: number;
}

interface DatosObservacion {
  /** URL del QR (o del portal) del ticket, tal cual viene impresa. */
  portalUrl: string;
  nota?: string;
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

/** Dominios que pertenecen al portal: host del QR + host final tras redirecciones. */
const hostsDelPortal = new Set<string>();

function esDelPortal(url: string): boolean {
  try {
    return hostsDelPortal.has(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** XHR, fetch o documento: los portales de formularios navegan con POST de página completa. */
function esRastreable(request: Request): boolean {
  const tipo = request.resourceType();
  return tipo === 'xhr' || tipo === 'fetch' || tipo === 'document';
}

/**
 * Clasifica SOLO por ruta (sin dominio): nombres como facturacion…com.mx o
 * facturasoltec.com contienen "factur" y marcaban TODO como FACTURACION.
 * La telemetría propia del dominio (Cloudflare RUM, métricas) se cuenta aparte.
 */
function clasificarApi(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'API_PORTAL';
  }
  const ruta = `${u.pathname}${u.search}`.toLowerCase();
  if (/^\/cdn-cgi\/|^\/gmetrics\/|telemetry|analytics/.test(ruta)) return 'TELEMETRIA_INTERNA';
  if (/captcha|turnstile|recaptcha/.test(ruta)) return 'CAPTCHA';
  if (/login|signin|session|auth/.test(ruta)) return 'AUTENTICACION';
  if (/ticket|itu|order|comprob|validate/.test(ruta)) return 'VALIDACION_TICKET';
  if (/rfc|client|fiscal|receptor/.test(ruta)) return 'VALIDACION_RECEPTOR';
  if (/emit|invoice|factur|timbr|cfdi/.test(ruta)) return 'FACTURACION';
  if (/xml/.test(ruta)) return 'DESCARGA_XML';
  if (/pdf/.test(ruta)) return 'DESCARGA_PDF';
  return 'API_PORTAL';
}

function apiUrl(request: Request): string {
  return `${request.method()} ${urlSegura(request.url())}`;
}

/**
 * Cuerpo de POST saneado: revela el esquema de la API sin exponer datos.
 * Los valores de campos sensibles se enmascaran POR NOMBRE DE CLAVE
 * (razonSocial, correo, rfc, cp…): un correo URL-codificado (%40) escapa al
 * regex de correos y los nombres no tenían regla — la corrida de Soltec
 * del 31-dic lo evidenció.
 */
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

async function abrirNavegador() {
  const ejecutable = process.env.OBSERVADOR_BROWSER_PATH?.trim();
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

async function captura(pagina: Page, nombre: string): Promise<void> {
  if (!dirEvidencia) return;
  try {
    await pagina.screenshot({ path: join(dirEvidencia, `${nombre}.png`) });
    log('CAPTURA_OK', nombre);
  } catch {
    // la página puede estar navegando o cerrándose
  }
}

/** Campos visibles del formulario (tag + atributos, sin valores). */
async function camposVisibles(pagina: Page): Promise<string[]> {
  return pagina.evaluate(() => {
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
}

let firmaUltimoCenso = '';

/** Registra el censo de campos SOLO cuando la estructura visible cambia. */
async function censoSiCambia(pagina: Page): Promise<void> {
  try {
    const campos = await camposVisibles(pagina);
    if (campos.length === 0) return;
    const firma = campos.join('||');
    if (firma === firmaUltimoCenso) return;
    firmaUltimoCenso = firma;
    for (let i = 0; i < campos.length; i += 5) {
      log('CENSO', `[${i + 1}-${Math.min(i + 5, campos.length)}/${campos.length}] ${campos.slice(i, i + 5).join('  ||  ')}`, 1200);
    }
  } catch {
    // página navegando o cerrándose
  }
}

/** Errores de navegación que no son fallos del portal: ruido del monitor. */
function esRuidoDeNavegacion(error: unknown): boolean {
  const mensaje = error instanceof Error ? error.message : String(error);
  return /Execution context was destroyed|Target closed|has been closed|Navigation/i.test(mensaje);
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

async function main(): Promise<void> {
  const rutaDatos = resolve(DATA_FILE);
  let datos: DatosObservacion;
  try {
    datos = JSON.parse(readFileSync(rutaDatos, 'utf8')) as DatosObservacion;
  } catch (error) {
    throw new Error(
      `No se pudo leer ${rutaDatos}. Crea el archivo con { "portalUrl": "https://…" } ` +
      `(ejemplo en test/diagnostico/portal-test.ejemplo.json). Detalle: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  const url = new URL(datos.portalUrl);
  if (url.protocol !== 'https:') {
    throw new Error('URL no permitida: el portal debe usar HTTPS.');
  }
  hostsDelPortal.add(url.hostname.toLowerCase());

  // Evidencia durable por corrida (§10.3); data/ está fuera de Git.
  dirEvidencia = `data/evidencia/observador/${url.hostname.toLowerCase()}/${new Date().toISOString().replace(/[:.]/g, '-')}`;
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
    if (!esRastreable(request)) return;
    if (!esDelPortal(request.url())) {
      resumen.telemetria += 1;
      return;
    }
    if (clasificarApi(request.url()) === 'TELEMETRIA_INTERNA') {
      resumen.telemetriaInterna += 1;
      return;
    }
    const etapa = request.resourceType() === 'document' ? 'NAVEGACION' : clasificarApi(request.url());
    const clave = `${etapa} ${apiUrl(request)}`;
    eventosApi.set(clave, (eventosApi.get(clave) ?? 0) + 1);
    log(etapa, `→ ${apiUrl(request)}${cuerpoSanitizado(request)}`);
  });

  pagina.on('requestfailed', (request) => {
    if (!esRastreable(request)) return;
    if (!esDelPortal(request.url())) return;
    resumen.solicitudesFallidas += 1;
    log('ERROR_RED', `${request.resourceType()} ${apiUrl(request)}: ${request.failure()?.errorText ?? 'fallo sin detalle'}`);
  });

  pagina.on('response', (response: Response) => {
    const request = response.request();
    if (!esRastreable(request)) return;
    if (!esDelPortal(request.url())) return;
    if (clasificarApi(request.url()) === 'TELEMETRIA_INTERNA') return;
    const etapa = request.resourceType() === 'document' ? 'NAVEGACION' : clasificarApi(request.url());
    if (response.status() >= 400) resumen.respuestasHttpError += 1;
    const etiqueta = response.status() >= 400 ? 'ERROR_HTTP' : etapa;
    const prefijo = response.status() >= 400 ? 'falló' : 'respondió';
    log(etiqueta, `${prefijo} ${apiUrl(request)} → HTTP ${response.status()}`);
  });

  console.log('\nObservador de portal — tú operas, la herramienta registra');
  log('INICIO', `portal=${url.hostname}; navegador=visible; evidencia=${dirEvidencia}`);
  if (datos.nota) log('INICIO', `nota=${datos.nota}`);
  console.log('Opera el portal con tu ticket: folio/ITU, CAPTCHA, formulario y, si decides emitir, haz el clic tú.');

  let tituloFinal = '';
  let urlFinal = '';
  try {
    log('ETAPA_1', 'abriendo la URL del QR');
    await pagina.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 60000 });
    urlFinal = pagina.url();
    hostsDelPortal.add(new URL(urlFinal).hostname.toLowerCase()); // redirecciones del portal
    tituloFinal = await pagina.title();
    log('ETAPA_1_OK', `página cargada; título="${tituloFinal}"; URL final=${urlSegura(urlFinal)}`);
    if (url.search.length > 0 && !urlFinal.includes('?')) {
      log('AVISO', 'la URL del QR llevaba parámetros y la página final ya no los tiene: el portal puede pedir el código del ticket a mano');
    }
    await captura(pagina, '01-inicio');
    await censoSiCambia(pagina);
  } catch (error) {
    log('ETAPA_1_FALLO', error instanceof Error ? error.stack ?? error.message : String(error));
  }

  const inicioCapturas = Date.now();
  const monitor = setInterval(() => {
    void censoSiCambia(pagina).catch(() => undefined);
    void captura(pagina, `auto-${Math.round((Date.now() - inicioCapturas) / 1000)}s`).catch(() => undefined);
  }, CAPTURA_INTERVALO_MS);
  const monitorUi = setInterval(() => {
    void capturarErroresInterfaz(pagina, mensajesInterfaz, resumen).catch((error: unknown) => {
      if (!pagina.isClosed() && !esRuidoDeNavegacion(error)) {
        log('ERROR_MONITOR_UI', error instanceof Error ? error.message : String(error));
      }
    });
  }, 750);

  const readline = createInterface({ input: stdin, output: stdout });
  try {
    await readline.question('\nOpera el portal (la observación es el punto). Al terminar (con o sin factura emitida), vuelve aquí y presiona Enter.\n');
  } finally {
    readline.close();
    clearInterval(monitor);
    clearInterval(monitorUi);
    await capturarErroresInterfaz(pagina, mensajesInterfaz, resumen).catch((error: unknown) => {
      if (!esRuidoDeNavegacion(error)) {
        log('ERROR_MONITOR_UI', error instanceof Error ? error.message : String(error));
      }
    });
    await censoSiCambia(pagina).catch(() => undefined);
    await captura(pagina, '99-final');
    await navegador.close();
    registroJsonl?.end();
  }

  writeFileSync(
    join(dirEvidencia, 'resumen.json'),
    JSON.stringify(
      {
        generadoEn: new Date().toISOString(),
        portal: url.hostname,
        tituloFinal,
        urlFinal: urlSegura(urlFinal),
        resumen,
        llamadasApi: Object.fromEntries(eventosApi),
      },
      null,
      2,
    ),
  );

  console.log('\nResumen de la observación');
  console.log(`  Errores JS de página: ${resumen.erroresPagina}`);
  console.log(`  Errores de consola: ${resumen.erroresConsola}`);
  console.log(`  Solicitudes del portal fallidas: ${resumen.solicitudesFallidas}`);
  console.log(`  Respuestas HTTP >= 400 del portal: ${resumen.respuestasHttpError}`);
  console.log(`  Mensajes de error visibles: ${resumen.erroresInterfaz}`);
  console.log(`  Telemetría de terceros (omitida): ${resumen.telemetria}`);
  console.log(`  Telemetría interna del portal (omitida): ${resumen.telemetriaInterna}`);
  console.log(`  Llamadas/navegaciones del portal observadas: ${eventosApi.size}`);
  for (const [evento, cantidad] of eventosApi) {
    console.log(`  ${cantidad}× ${evento}`);
  }
  console.log(`\nEvidencia de esta corrida: ${dirEvidencia} (diagnostico.jsonl, capturas y resumen.json)`);
  console.log('Con esta evidencia se decide la modalidad del conector (HTTP / navegador / correo).');
}

main().catch((error: unknown) => {
  log('FATAL', error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
