/**
 * Conector contra el portal simulado (test/portal-mock/servidor.ts).
 * Demuestra el contrato completo: verificación previa, emisión con
 * clasificación de resultado incierto, consulta de emisión y recuperación
 * documental independiente.
 */
import { ErrorSesionExpirada, ErrorTransitorio } from '../../nucleo/errores';
import type { ConectorDescriptor } from '../../nucleo/modelo';
import type {
  Conector, ContextoEjecucion, ResultadoConsulta, ResultadoEmision, ResultadoVerificacion,
} from '../contrato';

export const DESCRIPTOR_MOCK: ConectorDescriptor = {
  id: 'mockgas',
  proveedor: 'MOCK-GAS',
  comercio: 'gasomock',
  metodo: 'HTTP',
  version: '1.0.0',
  camposRequeridos: ['folio', 'estacion', 'fecha', 'total'],
  politicaSesion: 'EXCLUSIVA',
  limiteConcurrencia: 2,
  habilitado: true,
  notas: 'Conector de laboratorio contra el portal simulado del M1.',
  emisorRfc: 'MOK123456ABC', // el emisor del CFDI que produce el portal simulado
};

const TIMEOUT_EMISION_MS = 1200;
const TIMEOUT_GENERAL_MS = 5000;

export function crearConectorMock(baseUrl: string, version = DESCRIPTOR_MOCK.version): Conector {
  async function pedir(ruta: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      return await fetch(`${baseUrl}${ruta}`, { ...init, signal: ctl.signal });
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') throw e;
      // Conexión rechazada / DNS: la solicitud nunca llegó al portal.
      throw new ErrorTransitorio(`PORTAL_INALCANZABLE:${e instanceof Error ? e.message : e}`);
    } finally {
      clearTimeout(t);
    }
  }

  /** Traduce códigos HTTP del portal a errores tipados del contrato. */
  function verificarStatus(res: Response): void {
    if (res.status === 401) throw new ErrorSesionExpirada();
    if (res.status === 503) throw new ErrorTransitorio('PORTAL_NO_DISPONIBLE');
    if (!res.ok) throw new Error(`HTTP_${res.status}`);
  }

  return {
    descriptor: { ...DESCRIPTOR_MOCK, version },

    async verificarTicket(ctx: ContextoEjecucion): Promise<ResultadoVerificacion> {
      const { folio, estacion, fecha } = ctx.ticket;
      const res = await pedir(
        `/api/verificar?folio=${encodeURIComponent(folio)}&estacion=${encodeURIComponent(estacion)}&fecha=${encodeURIComponent(fecha)}`,
        { method: 'GET' },
        TIMEOUT_GENERAL_MS
      );
      verificarStatus(res);
      const d = (await res.json()) as { status: string; uuid?: string; mensaje?: string };
      if (d.status === '0') return { estado: 'VALIDO', mensaje: d.mensaje };
      if (d.status === '2') return { estado: 'YA_FACTURADO', uuid: d.uuid, mensaje: d.mensaje };
      return { estado: 'NO_ENCONTRADO', mensaje: d.mensaje ?? 'ticket no existe' };
    },

    async emitir(ctx: ContextoEjecucion): Promise<ResultadoEmision> {
      const cuerpo = {
        folio: ctx.ticket.folio,
        estacion: ctx.ticket.estacion,
        fecha: ctx.ticket.fecha,
        total: ctx.ticket.total,
        receptorRfc: ctx.receptor.rfc,
      };
      let res: Response;
      try {
        res = await pedir('/api/emitir', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(cuerpo),
        }, TIMEOUT_EMISION_MS);
      } catch (e) {
        if (e instanceof Error && e.name === 'AbortError') {
          // Timeout DESPUÉS de enviar: pudo haberse emitido (§7.1, caso 1).
          return { resultado: 'INCIERTO', detalle: 'timeout tras solicitar emisión' };
        }
        throw e;
      }
      verificarStatus(res);
      const texto = await res.text();
      let d: Record<string, unknown>;
      try {
        d = JSON.parse(texto) as Record<string, unknown>;
      } catch {
        return { resultado: 'NO_RECONOCIDO', detalle: `respuesta no interpretable: ${texto.slice(0, 80)}` };
      }
      if (d.exito === true && typeof d.uuid === 'string') return { resultado: 'EMITIDO', uuid: d.uuid };
      if (d.exito === false && d.codigo === 'YA_FACTURADO' && typeof d.uuid === 'string') {
        return { resultado: 'YA_FACTURADO', uuid: d.uuid };
      }
      return { resultado: 'NO_RECONOCIDO', detalle: `estructura inesperada: ${texto.slice(0, 80)}` };
    },

    async consultarEmision(ctx: ContextoEjecucion): Promise<ResultadoConsulta> {
      const res = await pedir(
        `/api/consulta?folio=${encodeURIComponent(ctx.ticket.folio)}`,
        { method: 'GET' },
        TIMEOUT_GENERAL_MS
      );
      verificarStatus(res);
      const d = (await res.json()) as { encontrado: boolean; uuid?: string };
      return { encontrado: Boolean(d.encontrado), uuid: d.uuid };
    },

    async recuperarXml(_ctx: ContextoEjecucion, uuid: string): Promise<Buffer> {
      const res = await pedir(`/api/xml/${uuid}`, { method: 'GET' }, TIMEOUT_GENERAL_MS);
      verificarStatus(res);
      if (res.status === 404) throw new Error(`XML_NO_ENCONTRADO:${uuid}`);
      const texto = await res.text();
      return Buffer.from(texto, 'utf8');
    },

    async recuperarPdf(_ctx: ContextoEjecucion, uuid: string): Promise<Buffer> {
      const res = await pedir(`/api/pdf/${uuid}`, { method: 'GET' }, TIMEOUT_GENERAL_MS);
      verificarStatus(res);
      if (res.status === 404) throw new Error(`PDF_NO_ENCONTRADO:${uuid}`);
      const arr = await res.arrayBuffer();
      return Buffer.from(arr);
    },
  };
}
