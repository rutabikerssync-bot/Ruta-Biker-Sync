import { describe, expect, it } from 'vitest';
import { newDb } from 'pg-mem';
import { buildApp } from '../src/app.js';
import type { DbExecutor } from '../src/db/pool.js';

const TEST_ADMIN_KEY = 'test-admin-key-debug-ip-2026-strong-secret';

function createMemDb(): DbExecutor {
  const mem = newDb();
  const { Pool } = mem.adapters.createPg();
  return new Pool() as unknown as DbExecutor;
}

describe('GET /v1/admin/debug/ip (temporal para medir hops de Render)', () => {
  it('T1: sin autenticación → 401 UNAUTHORIZED_ADMIN', async () => {
    const app = await buildApp({
      db: createMemDb(),
      logger: false,
      env: { ...process.env, NODE_ENV: 'test', ADMIN_API_KEY: TEST_ADMIN_KEY, TRUST_PROXY: '1' }
    });

    const res = await app.inject({
      method: 'GET',
      url: '/v1/admin/debug/ip'
    });

    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('UNAUTHORIZED_ADMIN');
    await app.close();
  });

  it('T2: con cookie de sesión admin y cabeceras proxy → 200 con ip, ips, xff, proto y trustProxy', async () => {
    const app = await buildApp({
      db: createMemDb(),
      logger: false,
      env: { ...process.env, NODE_ENV: 'test', ADMIN_API_KEY: TEST_ADMIN_KEY, TRUST_PROXY: '2' }
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/v1/admin/session',
      payload: { apiKey: TEST_ADMIN_KEY }
    });
    expect(loginRes.statusCode).toBe(200);
    const setCookie = loginRes.headers['set-cookie'];
    const cookieHeader = Array.isArray(setCookie) ? setCookie[0].split(';')[0] : String(setCookie).split(';')[0];

    const res = await app.inject({
      method: 'GET',
      url: '/v1/admin/debug/ip',
      headers: {
        cookie: cookieHeader,
        'x-forwarded-for': '203.0.113.10, 198.51.100.2',
        'x-forwarded-proto': 'https'
      }
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Object.keys(body).sort()).toEqual(['ip', 'ips', 'proto', 'trustProxy', 'xff']);
    expect(body.ip).toBe('203.0.113.10');
    expect(Array.isArray(body.ips)).toBe(true);
    expect(body.xff).toBe('203.0.113.10, 198.51.100.2');
    expect(body.proto).toBe('https');
    expect(body.trustProxy).toBe('2');

    await app.close();
  });
});
