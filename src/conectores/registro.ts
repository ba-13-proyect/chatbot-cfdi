/**
 * Connector Registry (§5.2): los conectores se declaran con metadatos
 * (método, versión, campos requeridos, política de sesión, límites) y la
 * resolución por comercio queda desacoplada del canal y de los workers.
 * Semilla de datos inspirada en connectorDiscovery.ts (KlientIA).
 */
import type { ConectorDescriptor } from '../nucleo/modelo';
import type { Conector } from './contrato';
import { crearConectorMock, DESCRIPTOR_MOCK } from './adaptadores/mock';
import { crearConectorPetro7, DESCRIPTOR_PETRO7 } from './adaptadores/petro7';
import { crearConectorSoltec, DESCRIPTOR_SOLTEC } from './adaptadores/soltec';
import { crearConectorOxxoGas, DESCRIPTOR_OXXOGAS } from './adaptadores/oxxogas';
import { crearConectorPacPropio, DESCRIPTOR_PAC_PROPIO } from './adaptadores/pac-propio';
import { configFinkokDesdeEntorno, crearPacFinkok } from '../pac/finkok';
import { configKontaiaDesdeEntorno, crearPacKontaia } from '../pac/kontaia';
import type { PacClient } from '../pac/contrato';

export interface EntradaConector {
  descriptor: ConectorDescriptor;
  conector: Conector;
}

export class RegistroConectores {
  private readonly porComercio = new Map<string, EntradaConector>();
  private readonly porId = new Map<string, EntradaConector>();

  registrar(entrada: EntradaConector): void {
    this.porComercio.set(entrada.descriptor.comercio, entrada);
    this.porId.set(entrada.descriptor.id, entrada);
  }

  /** Resolución comercio → conector (en M2 se amplía a sucursal/proveedor). */
  resolver(comercio: string): EntradaConector | null {
    return this.porComercio.get(comercio) ?? null;
  }

  obtener(id: string): EntradaConector | null {
    return this.porId.get(id) ?? null;
  }
}

export interface OpcionesRegistro {
  mockUrl?: string;
  /** Permite simular cambio de versión del conector (caso 15 de §11.1). */
  versionMock?: string;
  /**
   * Portal Soltec para pruebas (portal simulado). En producción el conector
   * NO se registra por accidente: exige SOLTEC_HABILITADO=1 (y opcional
   * SOLTEC_PORTAL_URL) porque emite CFDI reales.
   */
  soltecUrl?: string;
  /** Portal oxxoGas para pruebas (simulado). Producción: OXXOGAS_HABILITADO=1. */
  oxxogasUrl?: string;
  /** Emisión propia vía PAC para pruebas (cliente inyectado). */
  pac?: { cliente: PacClient; emisor: { rfc: string; nombre: string; regimenFiscal: string; lugarExpedicion: string } };
}

export function crearRegistro(opts: OpcionesRegistro = {}): RegistroConectores {
  const registro = new RegistroConectores();
  const mockUrl = opts.mockUrl ?? process.env.MOCK_PORTAL_URL;
  if (mockUrl) {
    registro.registrar({
      descriptor: { ...DESCRIPTOR_MOCK, version: opts.versionMock ?? DESCRIPTOR_MOCK.version },
      conector: crearConectorMock(mockUrl, opts.versionMock ?? DESCRIPTOR_MOCK.version),
    });
  }
  const petro7 = crearConectorPetro7();
  if (petro7) {
    registro.registrar({ descriptor: { ...DESCRIPTOR_PETRO7, habilitado: true }, conector: petro7 });
  }
  const soltecUrl =
    opts.soltecUrl ?? (process.env.SOLTEC_HABILITADO === '1' ? process.env.SOLTEC_PORTAL_URL ?? 'https://facturasoltec.com' : undefined);
  if (soltecUrl) {
    registro.registrar({
      descriptor: { ...DESCRIPTOR_SOLTEC, habilitado: true },
      conector: crearConectorSoltec({ baseUrl: soltecUrl }),
    });
  }
  const oxxogasUrl =
    opts.oxxogasUrl ?? (process.env.OXXOGAS_HABILITADO === '1' ? process.env.OXXOGAS_PORTAL_URL ?? 'https://facturacion.oxxogas.com' : undefined);
  if (oxxogasUrl) {
    registro.registrar({
      descriptor: { ...DESCRIPTOR_OXXOGAS, habilitado: true },
      conector: crearConectorOxxoGas({ baseUrl: oxxogasUrl }),
    });
  }
  if (opts.pac) {
    registro.registrar({
      descriptor: { ...DESCRIPTOR_PAC_PROPIO, habilitado: true, emisorRfc: opts.pac.emisor.rfc },
      conector: crearConectorPacPropio(opts.pac.cliente, opts.pac.emisor),
    });
  } else if (process.env.PAC_HABILITADO === '1') {
    // PAC reconfigurable por entorno (decisión comercial diferible):
    const emisor = {
      rfc: process.env.EMISOR_RFC ?? '',
      nombre: process.env.EMISOR_NOMBRE ?? '',
      regimenFiscal: process.env.EMISOR_REGIMEN ?? '601',
      lugarExpedicion: process.env.EMISOR_LUGAR_EXPEDICION ?? '00000',
    };
    if (!emisor.rfc || !emisor.nombre) {
      throw new Error('PAC_HABILITADO=1 sin EMISOR_RFC/EMISOR_NOMBRE');
    }
    const proveedor = (process.env.PAC_PROVEEDOR ?? 'FINKOK').toUpperCase();
    let cliente: PacClient;
    if (proveedor === 'KONTAIA') {
      const cfg = configKontaiaDesdeEntorno();
      if (!cfg) throw new Error('PAC_PROVEEDOR=KONTAIA sin KONTAIA_API_URL (ver .env.example)');
      cliente = crearPacKontaia(cfg);
    } else {
      const cfg = configFinkokDesdeEntorno();
      if (!cfg) {
        throw new Error('PAC_HABILITADO=1 sin configuración completa: se exige FINKOK_USUARIO, FINKOK_PASSWORD, EMISOR_CER, EMISOR_KEY, EMISOR_CSD_PASSWORD (ver .env.example)');
      }
      cliente = crearPacFinkok(cfg);
    }
    registro.registrar({
      descriptor: { ...DESCRIPTOR_PAC_PROPIO, habilitado: true, emisorRfc: emisor.rfc },
      conector: crearConectorPacPropio(cliente, emisor),
    });
  }
  return registro;
}
