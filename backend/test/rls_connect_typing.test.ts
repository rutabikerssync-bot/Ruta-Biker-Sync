import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import type { PoolClient, QueryResult } from 'pg';
import { buildApp } from '../src/app.js';
import type { DbExecutor } from '../src/db/pool.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const srcDir = join(here, '..', 'src');

function emptyResult(): QueryResult<any> {
  return { rows: [], rowCount: 0, command: 'SELECT', oid: 0, fields: [] };
}

let closeApp: (() => Promise<void>) | null = null;

afterEach(async () => {
  await closeApp?.();
  closeApp = null;
});

describe('P5 — connect() tipado y sin casts en getRlsPool()', () => {
  it('DbExecutor declara connect? y RlsDbExecutor exige PoolClient', () => {
    const poolSource = readFileSync(join(srcDir, 'db', 'pool.ts'), 'utf8');

    expect(poolSource).toMatch(/connect\?:\s*\(\)\s*=>\s*Promise<Client>/);
    expect(poolSource).toMatch(/export type RlsDbExecutor = Omit<DbExecutor, 'connect'>/);
    expect(poolSource).toMatch(/connect:\s*\(\)\s*=>\s*Promise<PoolClient>/);
  });

  it('getRlsPool no contiene el cast inseguro eliminado', () => {
    const appSource = readFileSync(join(srcDir, 'app.ts'), 'utf8');

    expect(appSource).not.toMatch(/as unknown as\s*\{[^}]*connect/);
    expect(appSource).not.toMatch(/\bdb as Pool\b/);
    expect(appSource).not.toMatch(/\bdb as RlsDbExecutor\b/);
    expect(appSource).toMatch(/function getRlsPool\(\): RlsDbExecutor \| null/);
    expect(appSource).toMatch(/isRlsDbExecutor\(db\) \? db : null/);
  });

  it('un DbExecutor sin connect() no habilita la ruta RLS (503)', async () => {
    const fakeDb: DbExecutor = {
      query: async () => emptyResult(),
      end: async () => undefined
    };
    const app = await buildApp({ db: fakeDb, logger: false });
    closeApp = () => app.close();

    const res = await app.inject({
      method: 'GET',
      url: `/v1/routes/${randomUUID()}/roster`,
      headers: { 'x-user-id': randomUUID() }
    });

    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'DB_UNAVAILABLE' });
  });

  it('un DbExecutor con connect() tipado sí habilita la ruta RLS', async () => {
    const fakeClient = {
      query: async () => emptyResult(),
      release: () => undefined
    } as unknown as PoolClient;
    const fakeDb: DbExecutor = {
      query: async () => emptyResult(),
      end: async () => undefined,
      connect: async () => fakeClient
    };
    const app = await buildApp({ db: fakeDb, logger: false });
    closeApp = () => app.close();

    const res = await app.inject({
      method: 'GET',
      url: `/v1/routes/${randomUUID()}/roster`,
      headers: { 'x-user-id': randomUUID() }
    });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'ROUTE_NOT_FOUND' });
  });
});
