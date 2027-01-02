/**
 * Persistencia SQLite con WAL (patrón verificado en src/db.js de facturasmxv1).
 * En M1, estado transaccional, cola durable e idempotencia viven aquí:
 * un solo almacén consistente para solicitudes, trabajos, emisiones,
 * documentos, entregas e historial de eventos.
 */
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type DB = Database.Database;

export function ahora(): string {
  return new Date().toISOString();
}

const ESQUEMA = `
CREATE TABLE IF NOT EXISTS solicitudes (
  id                 TEXT PRIMARY KEY,
  evento_origen_id   TEXT NOT NULL,
  usuario            TEXT,
  comercio           TEXT NOT NULL,
  sucursal           TEXT,
  ticket_json        TEXT NOT NULL,
  receptor_rfc       TEXT NOT NULL,
  receptor_json      TEXT NOT NULL,
  cuenta_id          TEXT NOT NULL,
  conector_id        TEXT,
  estado             TEXT NOT NULL,
  uuid               TEXT,
  emision_intentada  INTEGER NOT NULL DEFAULT 0,
  motivo_humano      TEXT,
  creado_en          TEXT NOT NULL,
  actualizado_en     TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_solicitudes_evento ON solicitudes(evento_origen_id);

CREATE TABLE IF NOT EXISTS eventos (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  solicitud_id    TEXT NOT NULL,
  estado_anterior TEXT,
  estado_nuevo    TEXT NOT NULL,
  detalle         TEXT,
  creado_en       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_eventos_solicitud ON eventos(solicitud_id);

CREATE TABLE IF NOT EXISTS trabajos (
  id               TEXT PRIMARY KEY,
  solicitud_id     TEXT NOT NULL,
  conector_id      TEXT NOT NULL,
  version_conector TEXT NOT NULL,
  cuenta_id        TEXT NOT NULL,
  estado           TEXT NOT NULL,
  intentos         INTEGER NOT NULL DEFAULT 0,
  max_intentos     INTEGER NOT NULL DEFAULT 5,
  claim_token      TEXT,
  heartbeat_en     TEXT,
  ultimo_error     TEXT,
  creado_en        TEXT NOT NULL,
  actualizado_en   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trabajos_estado ON trabajos(estado, creado_en);

CREATE TABLE IF NOT EXISTS emisiones (
  comercio     TEXT NOT NULL,
  folio        TEXT NOT NULL,
  receptor_rfc TEXT NOT NULL,
  uuid         TEXT NOT NULL,
  solicitud_id TEXT NOT NULL,
  creado_en    TEXT NOT NULL,
  PRIMARY KEY (comercio, folio, receptor_rfc)
);

CREATE TABLE IF NOT EXISTS documentos (
  solicitud_id  TEXT NOT NULL,
  tipo          TEXT NOT NULL,
  uuid          TEXT,
  contenido     BLOB NOT NULL,
  hash          TEXT NOT NULL,
  mime          TEXT NOT NULL,
  tamano        INTEGER NOT NULL,
  recuperado_en TEXT NOT NULL,
  PRIMARY KEY (solicitud_id, tipo)
);

CREATE TABLE IF NOT EXISTS entregas (
  solicitud_id  TEXT PRIMARY KEY,
  canal         TEXT NOT NULL,
  intentos      INTEGER NOT NULL DEFAULT 0,
  estado        TEXT NOT NULL,
  ultimo_error  TEXT,
  entregado_en  TEXT
);

-- Perfil fiscal del receptor: centro del dominio del producto. Un receptor
-- factura a MUCHOS comercios; los conectores son intercambiables detrás del
-- flujo común (patrón profiles.ts del donante KlientIA).
CREATE TABLE IF NOT EXISTS receptores (
  rfc           TEXT PRIMARY KEY,
  razon_social  TEXT NOT NULL,
  cp            TEXT NOT NULL,
  regimen       TEXT NOT NULL,
  uso_cfdi      TEXT NOT NULL,
  email         TEXT NOT NULL,
  creado_en     TEXT NOT NULL,
  actualizado_en TEXT NOT NULL
);

-- Avisos al administrador del sistema: intervenciones humanas, fallos
-- terminales y reintentos agotados. El usuario recibe su notificación por el
-- canal de entrega; estos avisos son del OPERADOR de la plataforma.
CREATE TABLE IF NOT EXISTS avisos_admin (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  tipo          TEXT NOT NULL,
  solicitud_id  TEXT,
  mensaje       TEXT NOT NULL,
  creado_en     TEXT NOT NULL,
  atendido_en   TEXT
);
CREATE INDEX IF NOT EXISTS idx_avisos_pendientes ON avisos_admin(atendido_en, creado_en);
`;

export function abrirDb(ruta: string): DB {
  mkdirSync(dirname(ruta), { recursive: true });
  const db = new Database(ruta);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.exec(ESQUEMA);
  return db;
}
