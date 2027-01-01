/**
 * Conector Petro 7 (HTTP) — reescritura de src/portales/petro7.js del donante
 * facturasmxv1 para el contrato propio. Cambios clave respecto al donante:
 *
 *  - CERO credenciales embebidas: Basic Auth llega por variable de entorno
 *    y debe pertenecer a una cuenta AUTORIZADA del comercio. La credencial
 *    embebida del repo original está comprometida (pública) y no se copia.
 *  - Pasos separados verificar / emitir / descargar XML / descargar PDF:
 *    la recuperación documental es independiente de la emisión (Fase E).
 *  - Errores tipados; sin resolución de CAPTCHA: un desafío humano deriva a
 *    intervención autorizada, nunca se evita (§9.4 del documento).
 *  - consultarEmision es conservador: el portal no expone consulta por folio,
 *    por lo que un resultado incierto queda en ISSUE_UNKNOWN → AWAITING_HUMAN.
 */
import { ErrorIntervencionHumana, ErrorSesionExpirada, ErrorTransitorio } from '../../nucleo/errores';
import type { ConectorDescriptor } from '../../nucleo/modelo';
import type {
  Conector, ContextoEjecucion, ResultadoConsulta, ResultadoEmision, ResultadoVerificacion,
} from '../contrato';

const TIMEOUT_VERIFICAR_MS = 20000;
const TIMEOUT_EMITIR_MS = 25000;
const TIMEOUT_DOCS_MS = 30000;

export const DESCRIPTOR_PETRO7: ConectorDescriptor = {
  id: 'petro7',
  proveedor: 'PETRO7',
  comercio: 'petro7',
  metodo: 'HTTP',
  version: '2.0.0',
  camposRequeridos: ['folio', 'estacion', 'fecha', 'webId'],
  politicaSesion: 'COMPARTIDA',
  limiteConcurrencia: 2,
  habilitado: false,
  notas:
    'Deshabilitado hasta configurar PETRO7_BASIC_AUTH con credencial autorizada. ' +
    'Requiere salida IP residencial MX en producción (los WAF suelen bloquear IPs de datacenter).',
};

export interface ConfigPetro7 {
  baseUrl?: string;
  basicAuth?: string;
}

export function crearConectorPetro7(cfg: ConfigPetro7 = {}): Conector | null {
  const base = (cfg.baseUrl ?? process.env.PETRO7_BASE_URL ?? 'https://tarjetapetro-7.com.mx/KJServices/webapi').replace(/\/+$/, '');
  const auth = cfg.basicAuth ?? process.env.PETRO7_BASIC_AUTH ?? '';
  if (!auth) return null; // sin credencial autorizada no se registra

  const HEADERS = {
    accept: 'application/json, text/plain, */*',
    authorization: auth,
    origin: 'https://tarjetapetro-7.com.mx',
    referer: 'https://tarjetapetro-7.com.mx/KPortalExterno/',
    'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  };

  async function pedir(ruta: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      return await fetch(`${base}${ruta}`, { ...init, signal: ctl.signal });
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') throw e;
      throw new ErrorTransitorio(`PORTAL_INALCANZABLE:${e instanceof Error ? e.message : e}`);
    } finally {
      clearTimeout(t);
    }
  }

  function verificarStatus(res: Response): void {
    if (res.status === 401 || res.status === 403) {
      // WAF/bloqueo de IP o credencial: decisión operativa, no reintento ciego.
      throw new ErrorIntervencionHumana('BLOQUEO_PORTAL');
    }
    if (res.status === 407 || res.status === 502 || res.status === 503 || res.status === 504) {
      throw new ErrorTransitorio(`PORTAL_NO_DISPONIBLE_HTTP_${res.status}`);
    }
    if (!res.ok) throw new Error(`HTTP_${res.status}`);
  }

  function formatearFecha(fecha: string): string {
    // Acepta DD/MM/YYYY o YYYY-MM-DD → YYYY-MM-DDT06:00:00.000Z (centro de México)
    let yyyy: string, mm: string, dd: string;
    if (fecha.includes('/')) {
      const [d, m, y] = fecha.split('/');
      [dd, mm, yyyy] = [d, m, y];
    } else {
      [yyyy, mm, dd] = fecha.split('-');
    }
    return `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}T06:00:00.000Z`;
  }

  return {
    descriptor: { ...DESCRIPTOR_PETRO7, habilitado: true },

    async verificarTicket(ctx: ContextoEjecucion): Promise<ResultadoVerificacion> {
      const webId = (ctx.ticket as unknown as Record<string, unknown>).webId as string | undefined;
      const res = await pedir(
        `/FacturacionService/verificaTicketWS2?estacion=${encodeURIComponent(ctx.ticket.estacion)}` +
        `&fechaTicket=${encodeURIComponent(formatearFecha(ctx.ticket.fecha))}` +
        `&noTicket=${encodeURIComponent(ctx.ticket.folio)}` +
        `&webId=${encodeURIComponent(webId ?? '')}`,
        { method: 'GET', headers: HEADERS },
        TIMEOUT_VERIFICAR_MS
      );
      if (res.status === 401) throw new ErrorSesionExpirada();
      verificarStatus(res);
      const d = (await res.json()) as { status: string; uuid?: string; mensajeValidacion?: string };
      if (d.status === '0') return { estado: 'VALIDO', mensaje: d.mensajeValidacion };
      if (d.status === '2') return { estado: 'YA_FACTURADO', uuid: d.uuid, mensaje: d.mensajeValidacion };
      return { estado: 'NO_ENCONTRADO', mensaje: d.mensajeValidacion ?? 'ticket no existe' };
    },

    async emitir(ctx: ContextoEjecucion): Promise<ResultadoEmision> {
      const webId = (ctx.ticket as unknown as Record<string, unknown>).webId as string | undefined;
      const tickets = JSON.stringify([{
        noEstacion: ctx.ticket.estacion,
        noTicket: ctx.ticket.folio,
        wid: webId ?? '',
        fechaTicket: formatearFecha(ctx.ticket.fecha),
        id: null,
      }]);
      const cuerpo = new URLSearchParams({
        cp: ctx.receptor.cp,
        email: ctx.receptor.email,
        facturaExpress: 'true',
        formaPagoAux: '01',
        idCliente: '-1',
        medioEmision: 'AUTOFACTURACIÓN',
        razon: ctx.receptor.razonSocial.toUpperCase(),
        regimenFiscalReceptor: ctx.receptor.regimen,
        rfc: ctx.receptor.rfc.toUpperCase(),
        selectedFormaPago: '01',
        tickets,
        usoCFDI: ctx.receptor.usoCfdi || 'G03',
      }).toString();
      let res: Response;
      try {
        res = await pedir('/FacturaExpressService', {
          method: 'POST',
          headers: { ...HEADERS, 'content-type': 'application/x-www-form-urlencoded' },
          body: cuerpo,
        }, TIMEOUT_EMITIR_MS);
      } catch (e) {
        if (e instanceof Error && e.name === 'AbortError') {
          return { resultado: 'INCIERTO', detalle: 'timeout tras solicitar emisión' };
        }
        throw e;
      }
      verificarStatus(res);
      const d = (await res.json()) as Array<{ cfdiDisponible?: boolean; uuid?: string; respuesta?: string }>;
      const r = d?.[0];
      if (!r) return { resultado: 'NO_RECONOCIDO', detalle: 'respuesta vacía del portal' };
      if (r.cfdiDisponible === true && r.uuid) return { resultado: 'EMITIDO', uuid: r.uuid };
      if (r.uuid) return { resultado: 'YA_FACTURADO', uuid: r.uuid };
      return { resultado: 'NO_RECONOCIDO', detalle: r.respuesta ?? 'respuesta no interpretable' };
    },

    async consultarEmision(): Promise<ResultadoConsulta> {
      // El portal no expone consulta por folio: política conservadora.
      // Un resultado incierto NO se reintenta a ciegas (deriva a ISSUE_UNKNOWN).
      return { encontrado: false };
    },

    async recuperarXml(ctx: ContextoEjecucion, uuid: string): Promise<Buffer> {
      const res = await pedir(
        `/FacturaExpressService/descargaCfdiXml?uuid=${encodeURIComponent(uuid)}&email=${encodeURIComponent(ctx.receptor.email)}`,
        { method: 'GET', headers: HEADERS },
        TIMEOUT_DOCS_MS
      );
      verificarStatus(res);
      const d = (await res.json()) as { xml?: string };
      if (!d.xml) throw new ErrorTransitorio('XML_VACIO');
      return Buffer.from(d.xml, 'utf8');
    },

    async recuperarPdf(_ctx: ContextoEjecucion, uuid: string): Promise<Buffer> {
      const res = await pedir(
        `/FacturaExpressService/descargaCfdiPdf?uuid=${encodeURIComponent(uuid)}&rfc=`,
        { method: 'GET', headers: HEADERS },
        TIMEOUT_DOCS_MS
      );
      verificarStatus(res);
      const d = (await res.json()) as { b64Pdf?: string };
      if (!d.b64Pdf) throw new ErrorTransitorio('PDF_VACIO');
      return Buffer.from(d.b64Pdf, 'base64');
    },
  };
}
