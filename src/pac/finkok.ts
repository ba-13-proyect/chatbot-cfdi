/**
 * Adaptador PAC Finkok (SOAP) — patrón de finkokService.ts del donante con
 * TODO por entorno: credenciales FINKOK_USUARIO/FINKOK_PASSWORD y CSD del
 * emisor EMISOR_* (las credenciales embebidas del donante están
 * COMPROMETIDAS y no se copian; rotar las propias en Finkok).
 *
 * Ambientes: DEMO (demo-facturacion.finkok.com) y PROD. El sello se genera
 * en local con el CSD (Anexo 20); Finkok timbra y devuelve el XML con el
 * Timbre Fiscal Digital. Sin configuración completa el adaptador NO se
 * registra (null) — nada de emisiones por accidente.
 */
import { readFileSync } from 'node:fs';
import type { PacClient, ResultadoTimbrado, SolicitudTimbrado } from './contrato';
import { cadenaOriginal, cargarCsd, construirXmlSinTimbrar, sellar, type CsdCargado } from './xml';

const ENDPOINTS = {
  DEMO: 'https://demo-facturacion.finkok.com/servicios/soap/stamp',
  PROD: 'https://facturacion.finkok.com/servicios/soap/stamp',
} as const;

export interface ConfigFinkok {
  usuario: string;
  password: string;
  ambiente: 'DEMO' | 'PROD';
  csd: CsdCargado;
  timeoutMs?: number;
}

export function configFinkokDesdeEntorno(): ConfigFinkok | null {
  const usuario = process.env.FINKOK_USUARIO;
  const password = process.env.FINKOK_PASSWORD;
  const cer = process.env.EMISOR_CER;
  const key = process.env.EMISOR_KEY;
  const csdPassword = process.env.EMISOR_CSD_PASSWORD;
  if (!usuario || !password || !cer || !key || !csdPassword) return null;
  try {
    const csd = cargarCsd(cer, key, csdPassword);
    return {
      usuario, password,
      ambiente: process.env.FINKOK_AMBIENTE === 'PROD' ? 'PROD' : 'DEMO',
      csd,
    };
  } catch {
    return null; // CSD ilegible: no registrar
  }
}

export function crearPacFinkok(cfg: ConfigFinkok): PacClient {
  const endpoint = ENDPOINTS[cfg.ambiente];
  const timeout = cfg.timeoutMs ?? 30_000;

  async function timbrar(s: SolicitudTimbrado): Promise<ResultadoTimbrado> {
    // En CFDI el ValorUnitario/Importe es NETO (antes de IVA):
    const subtotal = s.concepto.valorUnitario * s.concepto.cantidad;
    const iva = s.concepto.objetoImp === '02' ? subtotal * s.tasaIva : 0;
    const total = subtotal + iva;
    const cadena = cadenaOriginal(s, subtotal.toFixed(2), total.toFixed(2), cfg.csd.noCertificado);
    const sello = sellar(cadena, cfg.csd.privateKey);
    const xmlSinTimbrar = construirXmlSinTimbrar(s, cfg.csd, sello, subtotal, total);

    const xmlB64 = Buffer.from(xmlSinTimbrar, 'utf8').toString('base64');
    const envelope = `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:stam="http://facturacion.finkok.com/stamp">
   <soapenv:Header/>
   <soapenv:Body>
      <stam:stamp>
         <stam:xml>${xmlB64}</stam:xml>
         <stam:username>${cfg.usuario}</stam:username>
         <stam:password>${cfg.password}</stam:password>
      </stam:stamp>
   </soapenv:Body>
</soapenv:Envelope>`;

    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeout);
    let texto: string;
    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: 'stamp' },
        body: envelope,
        signal: ctl.signal,
      });
      texto = await resp.text();
    } finally {
      clearTimeout(t);
    }

    const fault = texto.match(/<faultstring>([^<]+)<\/faultstring>/i)?.[1];
    if (fault) throw new Error(`FINKOK_FALLO:${fault}`);
    const uuid = texto.match(/<(?:\w+:)?UUID>([^<]+)<\/(?:\w+:)?UUID>/i)?.[1]?.trim();
    let xml = texto.match(/<(?:\w+:)?xml>([^<]+)<\/(?:\w+:)?xml>/i)?.[1]?.trim();
    if (xml?.includes('&lt;')) {
      xml = xml.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
    }
    if (!uuid || !xml) throw new Error(`FINKOK_RESPUESTA_NO_INTERPRETABLE:${texto.slice(0, 200)}`);
    return {
      uuid, xml,
      fechaTimbrado: texto.match(/<(?:\w+:)?Fecha>([^<]+)<\/(?:\w+:)?Fecha>/i)?.[1]?.trim(),
      selloSat: texto.match(/<(?:\w+:)?SatSeal>([^<]+)<\/(?:\w+:)?SatSeal>/i)?.[1]?.trim(),
      noCertificadoSat: texto.match(/<(?:\w+:)?NoCertificadoSAT>([^<]+)<\/(?:\w+:)?NoCertificadoSAT>/i)?.[1]?.trim(),
    };
  }

  async function cancelar(uuid: string, motivo: '01' | '02' | '03' | '04'): Promise<{ cancelado: boolean; detalle?: string }> {
    // Finkok cancela con el RFC emisor registrado y el motivo SAT (servicio SOAP cancel)
    const rfcEmisor = process.env.EMISOR_RFC ?? '';
    const envelope = `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:can="http://facturacion.finkok.com/cancel">
   <soapenv:Header/>
   <soapenv:Body>
      <can:cancel>
         <can:username>${cfg.usuario}</can:username>
         <can:password>${cfg.password}</can:password>
         <can:taxpayer_id>${rfcEmisor}</can:taxpayer_id>
         <can:uuid>${uuid}</can:uuid>
         <can:motivo>${motivo}</can:motivo>
      </can:cancel>
   </soapenv:Body>
</soapenv:Envelope>`;
    const resp = await fetch(endpoint.replace('/stamp', '/cancel'), {
      method: 'POST', headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: 'cancel' }, body: envelope,
    });
    const texto = await resp.text();
    return { cancelado: /(?:\w+:)?cancelado>?s*(true|1)/i.test(texto), detalle: texto.slice(0, 300) };
  }

  return { proveedor: 'FINKOK', timbrar, cancelar };
}
