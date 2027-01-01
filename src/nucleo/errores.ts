/**
 * Errores tipados del núcleo. La clase determina qué hace el worker:
 *  - ErrorTransitorio        → el trabajo vuelve a la cola (reintento).
 *  - ErrorIntervencionHumana → el trabajo se suspende y la solicitud queda AWAITING_HUMAN.
 *  - ErrorFatalTerminal      → la solicitud cierra en FAILED_FINAL.
 */
export class ErrorTransitorio extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = 'ErrorTransitorio';
  }
}

export class ErrorIntervencionHumana extends Error {
  readonly motivo: string;
  constructor(motivo: string) {
    super(`INTERVENCION_HUMANA:${motivo}`);
    this.motivo = motivo;
    this.name = 'ErrorIntervencionHumana';
  }
}

export class ErrorSesionExpirada extends ErrorIntervencionHumana {
  constructor() {
    super('SESION_EXPIRADA');
    this.name = 'ErrorSesionExpirada';
  }
}

export class ErrorFatalTerminal extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = 'ErrorFatalTerminal';
  }
}
