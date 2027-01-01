/**
 * Scheduler con cuotas compartidas (§8.3): el límite efectivo de un trabajo
 * es el mínimo entre global, por conector y por cuenta/sesión. La exclusividad
 * de sesión (una ejecución a la vez por cuenta) reproduce las colas seriales
 * de facturaRouter.js del donante facturasmxv1, ahora como política y no como
 * código cableado.
 */
export interface Cuotas {
  /** Límite global de ejecuciones simultáneas. */
  global: number;
  /** Límite por conector ('*' = defecto). */
  porConector: Record<string, number>;
  /** Límite por cuenta/sesión ('*' = defecto: 1 = exclusiva). */
  porSesion: Record<string, number>;
}

export const CUOTAS_POR_DEFECTO: Cuotas = {
  global: Number(process.env.SCHEDULER_GLOBAL ?? 4),
  porConector: { '*': 2 },
  porSesion: { '*': 1 },
};

export class Scheduler {
  private readonly usoConector = new Map<string, number>();
  private readonly usoSesion = new Map<string, number>();
  private _enVuelo = 0;

  constructor(private readonly cuotas: Cuotas) {}

  get enVuelo(): number {
    return this._enVuelo;
  }

  limiteConector(conectorId: string): number {
    return this.cuotas.porConector[conectorId] ?? this.cuotas.porConector['*'] ?? 2;
  }

  limiteSesion(cuentaId: string): number {
    return this.cuotas.porSesion[cuentaId] ?? this.cuotas.porSesion['*'] ?? 1;
  }

  hayCapacidadGlobal(): boolean {
    return this._enVuelo < this.cuotas.global;
  }

  registrar(t: { conectorId: string; cuentaId: string }): void {
    this.usoConector.set(t.conectorId, (this.usoConector.get(t.conectorId) ?? 0) + 1);
    this.usoSesion.set(t.cuentaId, (this.usoSesion.get(t.cuentaId) ?? 0) + 1);
    this._enVuelo++;
  }

  liberar(t: { conectorId: string; cuentaId: string }): void {
    this.usoConector.set(t.conectorId, Math.max(0, (this.usoConector.get(t.conectorId) ?? 1) - 1));
    this.usoSesion.set(t.cuentaId, Math.max(0, (this.usoSesion.get(t.cuentaId) ?? 1) - 1));
    this._enVuelo = Math.max(0, this._enVuelo - 1);
  }

  /** Conectores que alcanzaron su límite: bloquean el reclamo de más trabajos. */
  conectoresSaturados(): string[] {
    return [...this.usoConector.entries()]
      .filter(([id, uso]) => uso >= this.limiteConector(id))
      .map(([id]) => id);
  }

  /** Cuentas con todos sus cupos de sesión ocupados: exclusividad. */
  sesionesOcupadas(): string[] {
    return [...this.usoSesion.entries()]
      .filter(([id, uso]) => uso > 0 && uso >= this.limiteSesion(id))
      .map(([id]) => id);
  }
}
