import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import type { DbExecutor } from '../src/db/pool.js';

/**
 * Regresión /ops: `/v1/users/fcm-token` devolvía 500 cuando la FK users(id) no
 * encontraba la sesión (usuario borrado o token con `sub` no-UUID). Debe ser un
 * 404 esperado, no un error inesperado.
 */
describe('POST /v1/users/fcm-token — errores de identidad', () => {
  let app: FastifyInstance;
  let failCode: string | undefined;

  const db: DbExecutor = {
    async query() {
      if (failCode) {
        throw Object.assign(new Error('db error'), { code: failCode });
      }
      return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] };
    },
    async end() {}
  };

  const uid = randomUUID();
  const payload = { token: 'fcm-token-de-prueba-123456', platform: 'android' as const };

  beforeAll(async () => {
    app = await buildApp({ db, logger: false });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it.each([
    ['23503', 'FK users(id) inexistente'],
    ['22P02', 'sub no-UUID']
  ])('%s (%s) → 404 USER_NOT_FOUND', async (code) => {
    failCode = code;
    const res = await app.inject({
      method: 'POST',
      url: '/v1/users/fcm-token',
      headers: { 'x-user-id': uid },
      payload
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe('USER_NOT_FOUND');
  });

  it('registra el token y responde 200 cuando la BD está sana', async () => {
    failCode = undefined;
    const res = await app.inject({
      method: 'POST',
      url: '/v1/users/fcm-token',
      headers: { 'x-user-id': uid },
      payload
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().success).toBe(true);
  });
});
