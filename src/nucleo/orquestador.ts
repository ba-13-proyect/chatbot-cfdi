/**
 * Orquestador transaccional (§6 del documento de arquitectura).
 *
 * Admisión (Fases A–C): registra la solicitud (idempotencia nivel 1),
 * resuelve comercio→conector contra el registro, valida campos requeridos
 * y encola un trabajo durable.
 *
 * Ejecución (Fases D–F): verificar → emitir → recuperar documentos →
 * validar → entregar → cerrar. La ejecución es REENTRANTE: todo avance se
 * persiste (UUID, documentos, estado) y cada reintentado continúa desde el
 * último punto confirmado en lugar de repetir la operación completa.
 *
 * Regla de oro (§7.1, caso 1): si la emisión quedó incierta tras enviarse
 * (timeout) y no hay confirmación, NUNCA se re-emite a ciegas — se consulta
 * al portal y, sin resultado concluyente, se deriva a intervención humana.
 */
import type { DB } from '../cola/db';
import { buscarEmision, registrarEmision } from './idempotencia';
import { aplicarEstado, crearSolicitud, guardarUuid, marcarEmisionIntentada, obtenerSolicitud, registrarConector } from './solicitudes';
import { ErrorFatalTerminal, ErrorIntervencionHumana, ErrorTransitorio } from './errores';
import type { Solicitud, SolicitudNueva, TipoDocumento } from './modelo';
import type { RegistroConectores } from '../conectores/registro';
import type { ContextoEjecucion } from '../conectores/contrato';
import { guardarDocumento, obtenerDocumento, tieneDocumento } from '../documentos/documentStore';
import { validarDocumentosDeSolicitud } from '../documentos/validadorCfdi';
import { entregar, type CanalEntrega } from '../entrega/entrega';
import { encolar } from '../cola/colaDurable';
import type { Cuotas } from '../cola/scheduler';

export interface Deps {
  registro: RegistroConectores;
  canal: CanalEntrega;
  cuotas?: Cuotas;
  log?: (mensaje: string) => void;
}

function loguear(deps: Deps, mensaje: string): void {
  (deps.log ?? console.log)(mensaje);
}

function aw(db: DB, id: string, motivo: string): never {
  aplicarEstado(db, id, 'AWAITING_HUMAN', motivo);
  throw new ErrorIntervencionHumana(motivo);
}

function ff(db: DB, id: string, motivo: string): never {
  aplicarEstado(db, id, 'FAILED_FINAL', motivo);
  throw new ErrorFatalTerminal(motivo);
}

/** Fase A: recepción + persistencia ANTES de confirmar el evento al canal. */
export function admitirSolicitud(db: DB, deps: Deps, nueva: SolicitudNueva): { solicitud: Solicitud; yaExistia: boolean } {
  const { solicitud, yaExistia } = crearSolicitud(db, nueva);
  if (yaExistia) {
    loguear(deps, `[admisión] evento duplicado ${nueva.eventoOrigenId} → solicitud existente ${solicitud.id}`);
    return { solicitud, yaExistia };
  }

  // Fase B: resolución comercio → conector (B1/B2/B3)
  aplicarEstado(db, solicitud.id, 'IDENTIFYING_MERCHANT', `comercio=${solicitud.comercio}`);
  aplicarEstado(db, solicitud.id, 'RESOLVING_CONNECTOR');
  const entrada = deps.registro.resolver(solicitud.comercio);
  if (!entrada) {
    aw(db, solicitud.id, `SIN_CONECTOR:${solicitud.comercio}`);
  }
  const { descriptor } = entrada!;
  if (!descriptor.habilitado) {
    aw(db, solicitud.id, `CONECTOR_DESHABILITADO:${descriptor.id}`);
  }
  const faltantes = descriptor.camposRequeridos.filter(
    (campo) => !(campo in solicitud.ticket) || (solicitud.ticket as unknown as Record<string, unknown>)[campo] === undefined
  );
  if (faltantes.length > 0) {
    aw(db, solicitud.id, `DATOS_INCOMPLETOS:${faltantes.join(',')}`);
  }
  registrarConector(db, solicitud.id, descriptor.id);

  // Fase C: trabajo transaccional durable
  aplicarEstado(db, solicitud.id, 'READY', `conector=${descriptor.id}@${descriptor.version}`);
  aplicarEstado(db, solicitud.id, 'QUEUED');
  encolar(db, solicitud.id, descriptor.id, descriptor.version, solicitud.cuentaId);
  return { solicitud: obtenerSolicitud(db, solicitud.id)!, yaExistia: false };
}

/** Fases D–F. Reentrante: reanuda desde el último avance persistido. */
export async function ejecutarSolicitud(db: DB, solicitudId: string, deps: Deps): Promise<void> {
  let s = obtenerSolicitud(db, solicitudId);
  if (!s) throw new Error(`Solicitud inexistente: ${solicitudId}`);
  if (s.estado === 'COMPLETED' || s.estado === 'FAILED_FINAL') return;

  const entrada = deps.registro.obtener(s.conectorId!);
  if (!entrada) throw new ErrorFatalTerminal(`CONECTOR_INEXISTENTE:${s.conectorId}`);
  const conector = entrada.conector;
  const ctx: ContextoEjecucion = {
    solicitudId: s.id, ticket: s.ticket, receptor: s.receptor,
    cuentaId: s.cuentaId, log: (m) => loguear(deps, `[${solicitudId}] ${m}`),
  };

  if (s.estado === 'AWAITING_HUMAN') {
    aplicarEstado(db, s.id, 'RUNNING', `reanudado tras intervención (${s.motivoHumano ?? 'motivo no registrado'})`);
  } else if (s.estado === 'QUEUED') {
    aplicarEstado(db, s.id, 'RUNNING');
  }
  s = obtenerSolicitud(db, s.id)!;

  // ── Fase D: emisión (se omite si ya hay UUID persistido) ──────────────
  let uuid = s.uuid;
  if (!uuid) {
    const previa = buscarEmision(db, { comercio: s.comercio, folio: s.ticket.folio, receptorRfc: s.receptor.rfc });
    if (previa) {
      aplicarEstado(db, s.id, 'CHECKING_EXISTING_INVOICE', 'idempotencia de negocio: emisión previa registrada');
      guardarUuid(db, s.id, previa);
      aplicarEstado(db, s.id, 'ISSUE_CONFIRMED', `emisión previa registrada (uuid ${previa}) — no se vuelve a emitir`);
      uuid = previa;
    }
  }

  if (!uuid && s.emisionIntentada) {
    // Reanudación tras resultado incierto: consultar ANTES de tocar emisión.
    aplicarEstado(db, s.id, 'CHECKING_EXISTING_INVOICE', 'reanudación segura tras resultado incierto');
    const consulta = await conector.consultarEmision(ctx);
    if (!consulta.encontrado || !consulta.uuid) {
      aw(db, s.id, 'EMISION_INCIERTA');
    }
    const reg = registrarEmision(
      db, { comercio: s.comercio, folio: s.ticket.folio, receptorRfc: s.receptor.rfc },
      consulta.uuid!, s.id
    );
    guardarUuid(db, s.id, reg.uuid);
    aplicarEstado(db, s.id, 'ISSUE_CONFIRMED', `confirmado por consulta tras resultado incierto (uuid ${reg.uuid})`);
    uuid = reg.uuid;
  }

  // Refrescar: los bloques anteriores modificaron el estado persistido y el
  // estado local (s.estado) queda obsoleto para las decisiones siguientes.
  s = obtenerSolicitud(db, s.id)!;

  if (!uuid) {
    aplicarEstado(db, s.id, 'CHECKING_EXISTING_INVOICE');
    const verificacion = await conector.verificarTicket(ctx);
    if (verificacion.estado === 'YA_FACTURADO' && verificacion.uuid) {
      const reg = registrarEmision(
        db, { comercio: s.comercio, folio: s.ticket.folio, receptorRfc: s.receptor.rfc },
        verificacion.uuid, s.id
      );
      guardarUuid(db, s.id, reg.uuid);
      aplicarEstado(db, s.id, 'ISSUE_CONFIRMED', `el portal reporta ticket ya facturado (uuid ${reg.uuid})`);
      uuid = reg.uuid;
    } else if (verificacion.estado === 'NO_ENCONTRADO') {
      ff(db, s.id, `TICKET_INVALIDO:${verificacion.mensaje ?? 'ticket no existe'}`);
    } else {
      aplicarEstado(db, s.id, 'ISSUING');
      // Se marca ANTES de enviar: si el proceso muere aquí, la reanudación
      // consulta en lugar de re-emitir.
      marcarEmisionIntentada(db, s.id, true);
      const resultado = await conector.emitir(ctx);
      if (resultado.resultado === 'EMITIDO' || resultado.resultado === 'YA_FACTURADO') {
        const reg = registrarEmision(
          db, { comercio: s.comercio, folio: s.ticket.folio, receptorRfc: s.receptor.rfc },
          resultado.uuid, s.id
        );
        guardarUuid(db, s.id, reg.uuid);
        aplicarEstado(db, s.id, 'ISSUE_CONFIRMED', `uuid ${reg.uuid}${reg.nueva ? '' : ' (emisión previa conservada)'}`);
        uuid = reg.uuid;
      } else if (resultado.resultado === 'INCIERTO' || resultado.resultado === 'NO_RECONOCIDO') {
        aplicarEstado(db, s.id, 'ISSUE_UNKNOWN', resultado.detalle);
        const consulta = await conector.consultarEmision(ctx);
        if (consulta.encontrado && consulta.uuid) {
          const reg = registrarEmision(
            db, { comercio: s.comercio, folio: s.ticket.folio, receptorRfc: s.receptor.rfc },
            consulta.uuid, s.id
          );
          guardarUuid(db, s.id, reg.uuid);
          aplicarEstado(db, s.id, 'ISSUE_CONFIRMED', `confirmado por consulta posterior (uuid ${reg.uuid})`);
          uuid = reg.uuid;
        } else {
          aw(db, s.id, 'EMISION_INCIERTA');
        }
      } else {
        const r = resultado as { resultado: string };
        ff(db, s.id, `ERROR_PORTAL:${r.resultado}`);
      }
    }
  } else if (!['ISSUE_CONFIRMED', 'RETRIEVING_XML', 'RETRIEVING_PDF', 'PARTIALLY_RECOVERED', 'VALIDATING', 'DELIVERING', 'CHECKING_EXISTING_INVOICE'].includes(s.estado)) {
    if (s.estado === 'RUNNING') {
      aplicarEstado(db, s.id, 'CHECKING_EXISTING_INVOICE', `uuid ${uuid} ya persistido`);
    }
    aplicarEstado(db, s.id, 'ISSUE_CONFIRMED', `uuid ${uuid} ya persistido`);
  }

  // ── Fase E: recuperación documental INDEPENDIENTE de la emisión ───────
  const faltantes: TipoDocumento[] = [];
  if (!tieneDocumento(db, s.id, 'XML')) {
    aplicarEstado(db, s.id, 'RETRIEVING_XML');
    try {
      const xml = await conector.recuperarXml(ctx, uuid);
      guardarDocumento(db, s.id, 'XML', uuid, xml);
    } catch (e) {
      if (e instanceof ErrorTransitorio) faltantes.push('XML');
      else throw e;
    }
  }
  if (!tieneDocumento(db, s.id, 'PDF')) {
    aplicarEstado(db, s.id, 'RETRIEVING_PDF');
    try {
      const pdf = await conector.recuperarPdf(ctx, uuid);
      guardarDocumento(db, s.id, 'PDF', uuid, pdf);
    } catch (e) {
      if (e instanceof ErrorTransitorio) faltantes.push('PDF');
      else throw e;
    }
  }
  if (faltantes.length > 0) {
    aplicarEstado(db, s.id, 'PARTIALLY_RECOVERED', `pendientes: ${faltantes.join('+')}`);
    throw new ErrorTransitorio(`DOCUMENTOS_PENDIENTES:${faltantes.join(',')}`);
  }

  // ── Fase F: validación y entrega ──────────────────────────────────────
  // Reanudación desde DELIVERING: los documentos ya fueron validados; un
  // reintento de entrega no repite la validación.
  if (s.estado !== 'DELIVERING') {
    aplicarEstado(db, s.id, 'VALIDATING');
  }
  const xml = obtenerDocumento(db, s.id, 'XML')!;
  const pdf = obtenerDocumento(db, s.id, 'PDF')!;
  // Emisor esperado: si el descriptor del conector declara el RFC del comercio,
  // un CFDI emitido por otro emisor no pasa la validación documental.
  const entradaConector = s.conectorId ? deps.registro.obtener(s.conectorId) : null;
  const errores = validarDocumentosDeSolicitud(xml.contenido, pdf.contenido, obtenerSolicitud(db, s.id)!, {
    emisorEsperado: entradaConector?.descriptor.emisorRfc,
  });
  if (errores.length > 0) {
    aw(db, s.id, `DISCREPANCIA_XML:${errores.join('; ')}`);
  }

  aplicarEstado(db, s.id, 'DELIVERING');
  await entregar(db, s.id, deps.canal);
  aplicarEstado(db, s.id, 'COMPLETED');
}
