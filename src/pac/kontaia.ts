/**
 * Adaptador PAC Kontaia (REST) — segundo proveedor seleccionable
 * (PAC_PROVEEDOR=KONTAIA), patrón de kontaiaClient.ts del donante.
 * El PAC REST timbra con SU configuración (no requiere CSD local):
 *   POST {KONTAIA_API_URL}/api/v1/facturacion/emitir-y-timbrar
 *   GET  {KONTAIA_API_URL}/api/v1/cfdi/{uuid}/xml · /pdf
 *
 * Mapeo snake_case pendiente de validar contra el servicio real
 * (corrida de captura): el payload sigue la forma observada en el donante.
 * Sin KONTAIA_API_URL el adaptador no se registra.
 */
import type { PacClient, ResultadoTimbrado, SolicitudTimbrado } from './contrato';
import { importesDe } from './contrato';

export interface ConfigKontaia {
  baseUrl: string;
  token?: string;
  timeoutMs?: number;
}

export function configKontaiaDesdeEntorno(): ConfigKontaia | null {
  const baseUrl = process.env.KONTAIA_API_URL?.replace(/\/+$/, '');
  if (!baseUrl) return null;
  return { baseUrl, token: process.env.KONTAIA_TOKEN, timeoutMs: 30_000 };
}

export function crearPacKontaia(cfg: ConfigKontaia): PacClient {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;

  async function pedir(ruta: string, init: RequestInit): Promise<Response> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), cfg.timeoutMs ?? 30_000);
    try {
      return await fetch(`${cfg.baseUrl}${ruta}`, { ...init, signal: ctl.signal });
    } finally {
      clearTimeout(t);
    }
  }

  return {
    proveedor: 'KONTAIA',

    async timbrar(s: SolicitudTimbrado): Promise<ResultadoTimbrado> {
      const { subtotal, iva, total } = importesDe(s);
      const resp = await pedir('/api/v1/facturacion/emitir-y-timbrar', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          emisor: {
            rfc: s.emisor.rfc,
            nombre: s.emisor.nombre,
            regimen_fiscal: s.emisor.regimenFiscal,
            lugar_expedicion: s.emisor.lugarExpedicion,
          },
          receptor: {
            rfc: s.receptor.rfc,
            razon_social: s.receptor.razonSocial,
            domicilio_fiscal_receptor: s.receptor.cp,
            regimen_fiscal_receptor: s.receptor.regimen,
            uso_cfdi: s.receptor.usoCfdi,
          },
          conceptos: s.conceptos.map((c) => ({
            clave_prod_serv: c.claveProdServ,
            cantidad: c.cantidad,
            clave_unidad: c.claveUnidad,
            descripcion: c.descripcion,
            valor_unitario: c.valorUnitario,
            importe: c.valorUnitario * c.cantidad,
            objeto_imp: c.objetoImp,
          })),
          serie: s.serie ?? 'A',
          folio: s.folio,
          forma_pago: s.formaPago,
          metodo_pago: s.metodoPago,
          moneda: s.moneda,
          subtotal: subtotal.toFixed(2),
          iva: iva.toFixed(2),
          total: total.toFixed(2),
          tasa_iva: s.tasaIva,
          generar_pdf: true,
        }),
      });
      const data = (await resp.json()) as Record<string, unknown>;
      if (!resp.ok) {
        const detail = data.detail as Record<string, unknown> | string | undefined;
        const mensaje =
          typeof detail === 'object' && detail !== null
            ? String(detail.mensaje ?? 'validación previa rechazada')
            : String(detail ?? data.mensaje ?? `HTTP ${resp.status}`);
        throw new Error(`KONTAIA_FALLO:${mensaje}`);
      }
      const uuid = String(data.uuid ?? '');
      const xml = String(data.xml ?? '');
      if (!uuid || !xml) throw new Error(`KONTAIA_RESPUESTA_NO_INTERPRETABLE:${JSON.stringify(data).slice(0, 200)}`);
      return {
        uuid,
        xml,
        fechaTimbrado: data.fecha_timbrado ? String(data.fecha_timbrado) : undefined,
      };
    },

    async cancelar(uuid: string, _motivo: '01' | '02' | '03' | '04'): Promise<{ cancelado: boolean; detalle?: string }> {
      const resp = await pedir(`/api/v1/facturacion/cancelar`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ uuid, motivo: _motivo }),
      });
      const data = (await resp.json()) as Record<string, unknown>;
      return { cancelado: resp.ok && Boolean(data.cancelado), detalle: String(data.mensaje ?? '').slice(0, 300) };
    },

    async documento(uuid: string): Promise<{ xml: string; pdf: Buffer } | null> {
      const xmlResp = await pedir(`/api/v1/cfdi/${encodeURIComponent(uuid)}/xml`, { method: 'GET', headers });
      const pdfResp = await pedir(`/api/v1/cfdi/${encodeURIComponent(uuid)}/pdf`, { method: 'GET', headers });
      if (!xmlResp.ok || !pdfResp.ok) return null;
      const xml = await xmlResp.text();
      const pdf = Buffer.from(await pdfResp.arrayBuffer());
      return xml && pdf.length > 0 ? { xml, pdf } : null;
    },
  };
}
