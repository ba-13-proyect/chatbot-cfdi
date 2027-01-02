/**
 * Worker de la cola durable: reclama trabajos respetando cuotas, ejecuta el
 * orquestador con heartbeat y clasifica los fallos (transitorio → reintento,
 * intervención humana → suspensión, otro → falla terminal).
 *
 * drenarCola procesa cada trabajo como máximo UNA vez por llamada: un
 * reintento espera al siguiente drenaje (backoff mínimo). Los trabajos
 * huérfanos (worker muerto, heartbeat vencido) se reclaman automáticamente.
 */
import type { DB } from './db';
import {
  completarTrabajo, contarTrabajosEnEstado, fallarTrabajo, latir,
  reclamarSiguiente, reintentarTrabajo, suspenderTrabajo,
} from './colaDurable';
import { CUOTAS_POR_DEFECTO, Scheduler, type Cuotas } from './scheduler';
import { aplicarEstado } from '../nucleo/solicitudes';
import { ejecutarSolicitud, type Deps } from '../nucleo/orquestador';
import { ErrorFatalTerminal, ErrorIntervencionHumana, ErrorTransitorio } from '../nucleo/errores';
import { registrarAviso } from '../avisos/avisos';
import type { TrabajoInfo } from '../nucleo/modelo';

export interface OpcionesDrenaje {
  staleMs?: number;
}

const LATIDO_MS = 500;

function dormir(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function drenarCola(db: DB, deps: Deps, opts: OpcionesDrenaje = {}): Promise<void> {
  const staleMs = opts.staleMs ?? 10_000;
  const cuotas: Cuotas = deps.cuotas ?? CUOTAS_POR_DEFECTO;
  const scheduler = new Scheduler(cuotas);
  const excluidos = new Set<string>();
  const promesas = new Set<Promise<void>>();

  for (;;) {
    if (!scheduler.hayCapacidadGlobal()) {
      if (scheduler.enVuelo === 0) break; // cuota global 0: nada que hacer
      await dormir(15);
      continue;
    }
    const trabajo = reclamarSiguiente(db, {
      excluidos: [...excluidos],
      sesionesOcupadas: scheduler.sesionesOcupadas(),
      conectoresSaturados: scheduler.conectoresSaturados(),
      staleMs,
    });
    if (!trabajo) {
      if (scheduler.enVuelo === 0) break; // cola vacía o bloqueada para este drenaje
      await dormir(15);
      continue;
    }
    excluidos.add(trabajo.id);
    scheduler.registrar(trabajo);
    const promesa = ejecutarTrabajo(db, deps, trabajo).finally(() => scheduler.liberar(trabajo));
    promesas.add(promesa);
    promesa.catch(() => undefined); // los errores ya se clasifican dentro
  }
  await Promise.allSettled(promesas);
}

async function ejecutarTrabajo(db: DB, deps: Deps, t: TrabajoInfo): Promise<void> {
  const latido = setInterval(() => latir(db, t.id), LATIDO_MS);
  try {
    await ejecutarSolicitud(db, t.solicitudId, deps);
    completarTrabajo(db, t.id);
  } catch (e) {
    const mensaje = e instanceof Error ? e.message : String(e);
    if (e instanceof ErrorIntervencionHumana) {
      suspenderTrabajo(db, t.id, e.motivo);
      registrarAviso(db, 'INTERVENCION_HUMANA', t.solicitudId, e.motivo);
      try {
        aplicarEstado(db, t.solicitudId, 'AWAITING_HUMAN', e.motivo);
      } catch {
        // ya estaba en AWAITING_HUMAN (mismo estado) o en estado terminal
      }
    } else if (e instanceof ErrorFatalTerminal) {
      fallarTrabajo(db, t.id, mensaje);
      registrarAviso(db, 'FALLO_TERMINAL', t.solicitudId, mensaje);
    } else if (e instanceof ErrorTransitorio) {
      const r = reintentarTrabajo(db, t.id, mensaje);
      if (r.agotado) {
        suspenderTrabajo(db, t.id, 'REINTENTOS_AGOTADOS');
        registrarAviso(db, 'REINTENTOS_AGOTADOS', t.solicitudId, mensaje);
        try {
          aplicarEstado(db, t.solicitudId, 'AWAITING_HUMAN', 'REINTENTOS_AGOTADOS');
        } catch {
          // estado ya terminal o transición no aplicable: se registra solo el trabajo
        }
      }
    } else {
      console.error(`[worker] error inesperado en trabajo ${t.id} (solicitud ${t.solicitudId}):`,
        e instanceof Error ? e.stack : e);
      fallarTrabajo(db, t.id, mensaje);
      registrarAviso(db, 'FALLO_TERMINAL', t.solicitudId, `ERROR_INESPERADO:${mensaje}`);
      try {
        aplicarEstado(db, t.solicitudId, 'FAILED_FINAL', mensaje);
      } catch {
        // la solicitud ya estaba en estado terminal
      }
    }
  } finally {
    clearInterval(latido);
  }
}

export function pendientesYEjecutando(db: DB): number {
  return contarTrabajosEnEstado(db, ['PENDIENTE', 'EJECUTANDO']);
}
