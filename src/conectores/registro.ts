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
  return registro;
}
