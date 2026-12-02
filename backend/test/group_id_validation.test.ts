import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import type { DbExecutor } from '../src/db/pool.js';

/**
 * Regresión: los parámetros de ruta se envían a columnas `uuid` de PostgreSQL.
 * Un id malformado producía `22P02` y un 500 (visible como "inesperado" en
 * /ops). Debe responder 400 con un código estable y nunca 5xx.
 */
const db: DbExecutor = {
  async query() {
    return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] };
  },
  async end() {}
};

const userId = randomUUID();
const validId = randomUUID();
const invalid = 'no-es-un-uuid';

type RouteCase = {
  name: string;
  method: 'GET' | 'POST' | 'DELETE' | 'PATCH';
  url: string;
  code: string;
};

const cases: RouteCase[] = [
  {
    name: 'GET custom-roles',
    method: 'GET',
    url: `/v1/groups/${invalid}/custom-roles`,
    code: 'INVALID_GROUP_ID'
  },
  {
    name: 'POST custom-roles',
    method: 'POST',
    url: `/v1/groups/${invalid}/custom-roles`,
    code: 'INVALID_GROUP_ID'
  },
  {
    name: 'DELETE custom-roles (grupo inválido)',
    method: 'DELETE',
    url: `/v1/groups/${invalid}/custom-roles/${validId}`,
    code: 'INVALID_GROUP_ID'
  },
  {
    name: 'DELETE custom-roles (rol inválido)',
    method: 'DELETE',
    url: `/v1/groups/${validId}/custom-roles/${invalid}`,
    code: 'INVALID_ROLE_ID'
  },
  {
    name: 'PATCH custom-role (grupo inválido)',
    method: 'PATCH',
    url: `/v1/groups/${invalid}/members/${validId}/custom-role`,
    code: 'INVALID_GROUP_ID'
  },
  {
    name: 'PATCH custom-role (usuario inválido)',
    method: 'PATCH',
    url: `/v1/groups/${validId}/members/${invalid}/custom-role`,
    code: 'INVALID_USER_ID'
  },
  {
    name: 'GET decisions',
    method: 'GET',
    url: `/v1/groups/${invalid}/decisions`,
    code: 'INVALID_GROUP_ID'
  },
  {
    name: 'POST decisions',
    method: 'POST',
    url: `/v1/groups/${invalid}/decisions`,
    code: 'INVALID_GROUP_ID'
  },
  {
    name: 'POST cast',
    method: 'POST',
    url: `/v1/decisions/${invalid}/cast`,
    code: 'INVALID_DECISION_ID'
  },
  {
    name: 'POST close',
    method: 'POST',
    url: `/v1/decisions/${invalid}/close`,
    code: 'INVALID_DECISION_ID'
  }
];

describe('Validación de UUID en rutas :id de custom-roles/decisions', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({ db });
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it.each(cases)('$name → 400 $code', async ({ method, url, code }) => {
    const res = await app.inject({ method, url, headers: { 'x-user-id': userId } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe(code);
  });

  it('la autenticación se evalúa antes que el parámetro', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/groups/${invalid}/custom-roles`
    });
    expect(res.statusCode).toBe(401);
  });

  it('un UUID válido supera el guard y no produce 5xx', async () => {
    const roles = await app.inject({
      method: 'GET',
      url: `/v1/groups/${validId}/custom-roles`,
      headers: { 'x-user-id': userId }
    });
    expect(roles.statusCode).toBe(200);
    expect(roles.json().roles).toEqual([]);

    const decisions = await app.inject({
      method: 'GET',
      url: `/v1/groups/${validId}/decisions`,
      headers: { 'x-user-id': userId }
    });
    expect(decisions.statusCode).toBe(200);
    expect(decisions.json().decisions).toEqual([]);
  });
});
