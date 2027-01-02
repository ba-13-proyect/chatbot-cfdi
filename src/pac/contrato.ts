/**
 * Contrato PAC — emisión propia de CFDI (modalidad que el donante KlientIA
 * probó con Finkok y Kontaia, y que la plataforma expone como un conector
 * más: API_OFICIAL). Un PAC timbra como emisor propio: NO pasa por portales
 * de comercios; el comercio es el propio emisor configurado.
 *
 * Configuración SOLO por entorno (lección de seguridad del donante: las
 * credenciales fallback embebidas están comprometidas y NO se copian):
 *   FINKOK_USUARIO, FINKOK_PASSWORD, FINKOK_AMBIENTE=DEMO|PROD
 *   EMISOR_RFC, EMISOR_NOMBRE, EMISOR_REGIMEN, EMISOR_LUGAR_EXPEDICION
 *   EMISOR_CER (ruta .cer), EMISOR_KEY (ruta .key), EMISOR_CSD_PASSWORD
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
  valorUnitario: number;
  objetoImp: '02' | '01' | '03';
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
  concepto: ConceptoCfdi; // M2: concepto único del ticket; el catálogo completo llega con la ingesta de línea de captura
  serie?: string;
  folio: string;
  formaPago: string;
  metodoPago: string;
  moneda: string;
  tipoCambio?: string;
  exportacion: string;
  /** Tasa de IVA a aplicar sobre el valor del concepto (0.16 por defecto). */
  tasaIva: number;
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
  /** Cancelación de CFDI por UUID (requiere CSD del emisor). */
  cancelar(uuid: string, motivo: '01' | '02' | '03' | '04'): Promise<{ cancelado: boolean; detalle?: string }>;
}
