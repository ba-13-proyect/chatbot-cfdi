/**
 * Contrato PAC — emisión propia de CFDI (modalidad API del documento de
 * arquitectura, probada por el donante con Finkok SOAP y Kontaia REST).
 * Un PAC timbra como emisor propio: NO pasa por portales de comercios.
 *
 * Proveedores seleccionables por entorno (reconfigurables sin código):
 *   PAC_PROVEEDOR=FINKOK  (SOAP, sellado CSD en local)
 *   PAC_PROVEEDOR=KONTAIA (REST)
 * Configuración SOLO por entorno (lección del donante: sus credenciales
 * fallback embebidas están COMPROMETIDAS y no se copian):
 *   FINKOK_USUARIO, FINKOK_PASSWORD, EMISOR_CER, EMISOR_KEY, EMISOR_CSD_PASSWORD
 *   KONTAIA_API_URL, KONTAIA_TOKEN
 *   EMISOR_RFC, EMISOR_NOMBRE, EMISOR_REGIMEN, EMISOR_LUGAR_EXPEDICION
 */
export interface Emisor {
  rfc: string;
  nombre: string;
  regimenFiscal: string;
  lugarExpedicion: string;
}

export interface ConceptoCfdi {
  claveProdServ: string;
  cantidad: number;
  claveUnidad: string;
  descripcion: string;
  /** NETO (antes de IVA), conforme a CFDI. */
  valorUnitario: number;
  objetoImp: '01' | '02' | '03';
}

export interface SolicitudTimbrado {
  emisor: Emisor;
  receptor: {
    rfc: string;
    razonSocial: string;
    cp: string;
    regimen: string;
    usoCfdi: string;
  };
  /** Desglose por línea (del OCR). La suma neto + IVA debe ser el total del ticket. */
  conceptos: ConceptoCfdi[];
  serie?: string;
  folio: string;
  formaPago: string;
  metodoPago: string;
  moneda: string;
  tipoCambio?: string;
  exportacion: string;
  /** Tasa de IVA a aplicar sobre cada concepto gravado (0.16 por defecto). */
  tasaIva: number;
}

export function importesDe(s: SolicitudTimbrado): { subtotal: number; iva: number; total: number } {
  const subtotal = s.conceptos.reduce((acc, c) => acc + c.valorUnitario * c.cantidad, 0);
  const iva = s.conceptos.reduce((acc, c) => (c.objetoImp === '02' ? acc + c.valorUnitario * c.cantidad * s.tasaIva : acc), 0);
  return { subtotal, iva, total: subtotal + iva };
}

export interface ResultadoTimbrado {
  uuid: string;
  xml: string;
  fechaTimbrado?: string;
  selloSat?: string;
  noCertificadoSat?: string;
}

/** Interfaz de PAC: Finkok (SOAP), Kontaia (REST) o simulado (pruebas). */
export interface PacClient {
  readonly proveedor: string;
  timbrar(s: SolicitudTimbrado): Promise<ResultadoTimbrado>;
  /** Cancelación de CFDI por UUID con motivo SAT (01 datos, 02 impago, 03 devolución, 04 otro). */
  cancelar(uuid: string, motivo: '01' | '02' | '03' | '04'): Promise<{ cancelado: boolean; detalle?: string }>;
  /** Recuperación de XML/PDF por UUID si el PAC la expone (Kontaia sí; Finkok por SOAP get, pendiente). */
  documento?(uuid: string): Promise<{ xml: string; pdf: Buffer } | null>;
}
