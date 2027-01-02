/**
 * Conector de EMISIÓN PROPIA vía PAC — modalidad API_OFICIAL del
 * documento de arquitectura, probada por el donante KlientIA con Finkok
 * (SOAP + CSD) y Kontaia (REST). El comercio es el propio emisor: NO hay
 * portal de autoservicio, el CFDI se timbra directamente.
 *
 * Al implementar el contrato de conector, la emisión propia obtiene GRATIS
 * toda la maquinaria: máquina de estados, idempotencia de negocio, cola
 * durable, document store, validación documental, entrega y métricas.
 *
 * Limitaciones honestas (M2): concepto único derivado del total del
 * ticket (el desglose por línea llega con la ingesta de captura de la
 * semana 1); consultarEmision es conservador (el PAC de pruebas no expone
 * consulta por folio → resultado incierto deriva a humano, nunca re-emite).
 */
import { ErrorIntervencionHumana, ErrorTransitorio } from '../../nucleo/errores';
import type { ConectorDescriptor } from '../../nucleo/modelo';
import type {
  Conector, ContextoEjecucion, ResultadoConsulta, ResultadoEmision, ResultadoVerificacion,
} from '../contrato';
import type { PacClient } from '../../pac/contrato';

export const DESCRIPTOR_PAC_PROPIO: ConectorDescriptor = {
  id: 'pac-propio',
  proveedor: 'PAC',
  comercio: 'emision-propia',
  metodo: 'API',
  version: '0.1.0',
  camposRequeridos: ['folio', 'total'],
  politicaSesion: 'COMPARTIDA',
  limiteConcurrencia: 2,
  habilitado: false,
  notas:
    'Emisión propia con PAC seleccionable (PAC_PROVEEDOR=FINKOK|KONTAIA). Usa el desglose por línea del ticket ' +
    '(conceptos del OCR) si viene; si no, un concepto único por el total. La suma del desglose debe cuadrar con ' +
    'el total o la emisión se rechaza ANTES de timbrar. Se activa con PAC_HABILITADO=1.',
};

const CONCEPTO_DEFECTO = {
  claveProdServ: '01010101',
  claveUnidad: 'H87',
  descripcion: 'VENTA DE MERCANCIA (TICKET)',
  objetoImp: '02' as const,
};
const TASA_IVA = 0.16;

export function crearConectorPacPropio(pac: PacClient, emisor: {
  rfc: string; nombre: string; regimenFiscal: string; lugarExpedicion: string;
}): Conector {
  return {
    descriptor: { ...DESCRIPTOR_PAC_PROPIO, habilitado: true, emisorRfc: emisor.rfc },

    async verificarTicket(): Promise<ResultadoVerificacion> {
      // La emisión propia no depende de un portal: el registro de venta es local.
      return { estado: 'VALIDO', mensaje: 'emisión propia: sin validación de portal' };
    },

    async emitir(ctx: ContextoEjecucion): Promise<ResultadoEmision> {
      const conceptos = ctx.ticket.conceptos?.length
        ? ctx.ticket.conceptos.map((c) => ({
            claveProdServ: c.claveProdServ,
            cantidad: c.cantidad,
            claveUnidad: c.claveUnidad,
            descripcion: c.descripcion,
            valorUnitario: c.valorUnitario,
            objetoImp: c.objetoImp ?? '02',
          }))
        : [{ ...CONCEPTO_DEFECTO, cantidad: 1, valorUnitario: Math.round((ctx.ticket.total / (1 + TASA_IVA)) * 1e6) / 1e6 }];
      // Guarda de consistencia: el desglose del OCR debe cuadrar con el
      // total del ticket ANTES de timbrar (un centavo de diferencia rechaza).
      const netoDesglose = conceptos.reduce((a, c) => a + c.valorUnitario * c.cantidad, 0);
      const ivaDesglose = conceptos.reduce((a, c) => (c.objetoImp === '02' ? a + c.valorUnitario * c.cantidad * TASA_IVA : a), 0);
      if (Math.abs(netoDesglose + ivaDesglose - ctx.ticket.total) > 0.011) {
        // El desglose del OCR no cuadra con el total: revisión humana,
        // nunca timbrar "por si acaso" ni fallar en terminal.
        throw new ErrorIntervencionHumana(
          `CONCEPTOS_NO_CUADRAN:desglose=${(netoDesglose + ivaDesglose).toFixed(2)} total=${ctx.ticket.total}`
        );
      }
      const r = await pac.timbrar({
        emisor: {
          rfc: emisor.rfc,
          nombre: emisor.nombre,
          regimenFiscal: emisor.regimenFiscal,
          lugarExpedicion: emisor.lugarExpedicion,
        },
        receptor: {
          rfc: ctx.receptor.rfc,
          razonSocial: ctx.receptor.razonSocial,
          cp: ctx.receptor.cp,
          regimen: ctx.receptor.regimen,
          usoCfdi: ctx.receptor.usoCfdi,
        },
        conceptos,
        folio: ctx.ticket.folio,
        formaPago: '01',
        metodoPago: 'PUE',
        moneda: 'MXN',
        exportacion: '01',
        tasaIva: TASA_IVA,
      });
      return { resultado: 'EMITIDO', uuid: r.uuid };
    },

    async consultarEmision(): Promise<ResultadoConsulta> {
      // Sin consulta por folio en el PAC de pruebas: conservador (nunca re-emitir a ciegas).
      return { encontrado: false };
    },

    async recuperarXml(_ctx: ContextoEjecucion, uuid: string): Promise<Buffer> {
      const doc = await pac.documento?.(uuid);
      if (!doc) throw new ErrorTransitorio(`XML_NO_DISPONIBLE_PAC:${uuid}`);
      return Buffer.from(doc.xml, 'utf8');
    },

    async recuperarPdf(_ctx: ContextoEjecucion, uuid: string): Promise<Buffer> {
      const doc = await pac.documento?.(uuid);
      if (!doc) throw new ErrorTransitorio(`PDF_NO_DISPONIBLE_PAC:${uuid}`);
      return doc.pdf;
    },
  };
}
