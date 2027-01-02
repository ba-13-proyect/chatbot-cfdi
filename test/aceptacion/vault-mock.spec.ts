/**
 * Suite MOCK del Session Vault — cifrado AES-256-GCM por cuenta, expiración
 * y rotación de clave. Sin VAULT_CLAVE el vault se niega a operar (fallo
 * explícito, nunca silencioso).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VaultSesiones } from '../../src/vault/vault';

test('vault-mock: guardar/leer sesión cifrada, aislada por cuenta y con expiración', async () => {
  const v = new VaultSesiones('clave-de-prueba');
  v.guardar('cuenta-1', 'oxxogas', { cookies: ['sesion=abc'], rfc: 'XAXX010101000' });

  assert.deepEqual(v.leer('cuenta-1', 'oxxogas'), { cookies: ['sesion=abc'], rfc: 'XAXX010101000' });
  assert.equal(v.leer('cuenta-2', 'oxxogas'), null, 'aislamiento por cuenta');
  assert.equal(v.leer('cuenta-1', 'soriana'), null, 'aislamiento por conector');

  v.guardar('cuenta-1', 'oxxogas', { cookies: ['nueva=xyz'] });
  assert.deepEqual(v.leer('cuenta-1', 'oxxogas'), { cookies: ['nueva=xyz'] }, 'reemplaza la previa');

  v.guardar('cuenta-3', 'oxxogas', { cookies: ['expira=ya'] }, 5); // TTL 5 ms
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(v.leer('cuenta-3', 'oxxogas'), null, 'sesión expirada no se devuelve');

  assert.equal(v.invalidarCuenta('cuenta-1'), 1, 'logout global de cuenta');
  assert.equal(v.leer('cuenta-1', 'oxxogas'), null);
});

test('vault-mock: rotación de clave re-cifra sin perder sesiones; sin clave no opera', () => {
  const v = new VaultSesiones('clave-vieja');
  v.guardar('cuenta-1', 'oxxogas', { cookies: ['sesion=abc'] });
  const n = v.rotarClave('clave-nueva');
  assert.equal(n, 1);
  assert.deepEqual(v.leer('cuenta-1', 'oxxogas'), { cookies: ['sesion=abc'] });
  assert.equal(v.esClaveActual('clave-nueva'), true);
  assert.equal(v.esClaveActual('clave-vieja'), false);

  assert.throws(() => new VaultSesiones(undefined), /VAULT_INACTIVO/);
});
