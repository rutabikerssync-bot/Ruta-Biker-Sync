import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { DbExecutor } from '../src/db/pool.js';
import { loginAdminAsCookie } from './helpers/adminSession.js';

const STRONG_ADMIN_KEY = 'rbs-prod-adm-7f3a9c2e8b1d4f6a0e5c8b2d9a4f1e7c';
const STRONG_OPS_TOKEN = 'rbs-prod-ops-9e4b2d7a1c6f8e3a5b0d2c9f4a7e1b6d';
const PROD_BASE_ENV: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  VITEST: '',
  ADMIN_API_KEY: STRONG_ADMIN_KEY,
  AUTH_TOKEN_KEYS_JSON: JSON.stringify({
    k1: 'rbs-prod-auth-key-3c8e1a5f9b2d7e4a6c0f8b3d1e5a9c7b'
  }),
  CORS_ALLOWED_ORIGINS: 'https://ruta-biker-sync.onrender.com',
  TRUST_PROXY: '3'
};

function makeMockDb(): DbExecutor {
  return {
    async query(sql: string) {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (s.startsWith('SELECT 1')) {
        return { rows: [{ ok: 1 }], rowCount: 1 };
      }
      if (s.includes('FROM support_tickets')) {
        return {
          rows: [{ critical_open: 0, unanswered_over_24h: 0, oldest_hours: null }],
          rowCount: 1
        };
      }
      if (s.includes('FROM moderation_reports')) {
        return { rows: [], rowCount: 0 };
      }
      if (s.includes('FROM users')) {
        return { rows: [], rowCount: 0 };
      }
      if (s.includes('FROM public_ride_listings')) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 0 };
    }
  } as unknown as DbExecutor;
}

describe('OPS_READONLY_TOKEN — Bloque 10A (fail-closed solo lectura)', () => {
  it('T1: las 5 rutas GET de monitoreo aceptan Authorization: Bearer <OPS_READONLY_TOKEN> y devuelven 200', async () => {
    const app = await buildApp({
      db: makeMockDb(),
      env: {
        NODE_ENV: 'test',
        ADMIN_API_KEY: STRONG_ADMIN_KEY,
        OPS_READONLY_TOKEN: STRONG_OPS_TOKEN
      }
    });
    try {
      const monitoringPaths = [
        '/v1/ops/health',
        '/v1/ops/metrics',
        '/v1/ops/alerts',
        '/v1/ops/snapshot',
        '/v1/ops/errors/recent'
      ];
      for (const url of monitoringPaths) {
        const res = await app.inject({
          method: 'GET',
          url,
          headers: { authorization: `Bearer ${STRONG_OPS_TOKEN}` }
        });
        expect(res.statusCode, `GET ${url} debe devolver 200 con OPS_READONLY_TOKEN`).toBe(200);
      }
    } finally {
      await app.close();
    }
  });

  it('T2: x-admin-key es rechazada con 401 en /v1/ops/health y /v1/admin/* (retirada en 10C); cookie HttpOnly sigue devolviendo 200', async () => {
    const app = await buildApp({
      db: makeMockDb(),
      env: {
        NODE_ENV: 'test',
        ADMIN_API_KEY: STRONG_ADMIN_KEY,
        OPS_READONLY_TOKEN: STRONG_OPS_TOKEN
      }
    });
    try {
      const opsByLegacy = await app.inject({
        method: 'GET',
        url: '/v1/ops/health',
        headers: { 'x-admin-key': STRONG_ADMIN_KEY }
      });
      expect(opsByLegacy.statusCode).toBe(401);

      const adminByLegacy = await app.inject({
        method: 'GET',
        url: '/v1/admin/analytics/overview',
        headers: { 'x-admin-key': STRONG_ADMIN_KEY }
      });
      expect(adminByLegacy.statusCode).toBe(401);

      const session = await loginAdminAsCookie(app, STRONG_ADMIN_KEY);
      const opsByCookie = await app.inject({
        method: 'GET',
        url: '/v1/ops/health',
        headers: session.headers()
      });
      expect(opsByCookie.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('T3: Authorization: Bearer <ADMIN_API_KEY> devuelve 401 en monitoreo (con y sin OPS_READONLY_TOKEN)', async () => {
    for (const opsToken of [STRONG_OPS_TOKEN, undefined]) {
      const app = await buildApp({
        db: makeMockDb(),
        env: {
          NODE_ENV: 'test',
          ADMIN_API_KEY: STRONG_ADMIN_KEY,
          ...(opsToken ? { OPS_READONLY_TOKEN: opsToken } : {})
        }
      });
      try {
        const res = await app.inject({
          method: 'GET',
          url: '/v1/ops/health',
          headers: { authorization: `Bearer ${STRONG_ADMIN_KEY}` }
        });
        expect(res.statusCode).toBe(401);
        expect(res.json()).toEqual({ error: 'UNAUTHORIZED_OPS_TOKEN' });
      } finally {
        await app.close();
      }
    }
  });

  it('T4: rutas mutantes UGC, lectura UGC y /v1/admin/* rechazan Bearer <OPS_READONLY_TOKEN> con 401', async () => {
    const app = await buildApp({
      db: makeMockDb(),
      env: {
        NODE_ENV: 'test',
        ADMIN_API_KEY: STRONG_ADMIN_KEY,
        OPS_READONLY_TOKEN: STRONG_OPS_TOKEN
      }
    });
    try {
      const forbiddenCalls: Array<{ method: 'GET' | 'POST'; url: string; payload?: Record<string, unknown> }> = [
        { method: 'POST', url: '/v1/ops/ugc/block', payload: { userId: '11111111-1111-4111-8111-111111111111', reason: 'test' } },
        { method: 'POST', url: '/v1/ops/ugc/unblock', payload: { userId: '11111111-1111-4111-8111-111111111111' } },
        { method: 'POST', url: '/v1/ops/ugc/reports/11111111-1111-4111-8111-111111111111/resolve', payload: { action: 'approve' } },
        { method: 'GET', url: '/v1/ops/ugc/reports' },
        { method: 'GET', url: '/v1/admin/analytics/overview' }
      ];
      for (const c of forbiddenCalls) {
        const res = await app.inject({
          method: c.method,
          url: c.url,
          headers: { authorization: `Bearer ${STRONG_OPS_TOKEN}` },
          ...(c.payload ? { payload: c.payload } : {})
        });
        expect(res.statusCode, `${c.method} ${c.url} debe rechazar OPS_READONLY_TOKEN`).toBe(401);
      }
    } finally {
      await app.close();
    }
  });

  it('T5: en producción sin OPS_READONLY_TOKEN arranca fail-closed (Bearer -> 401, x-admin-key -> 401, cookie -> 200)', async () => {
    const app = await buildApp({
      db: makeMockDb(),
      env: { ...PROD_BASE_ENV }
    });
    try {
      const byBearer = await app.inject({
        method: 'GET',
        url: '/v1/ops/health',
        headers: {
          authorization: `Bearer ${STRONG_OPS_TOKEN}`,
          'x-forwarded-proto': 'https'
        }
      });
      expect(byBearer.statusCode).toBe(401);
      expect(byBearer.json()).toEqual({ error: 'UNAUTHORIZED_OPS_TOKEN' });

      const byAdminKey = await app.inject({
        method: 'GET',
        url: '/v1/ops/health',
        headers: {
          'x-admin-key': STRONG_ADMIN_KEY,
          'x-forwarded-proto': 'https'
        }
      });
      expect(byAdminKey.statusCode).toBe(401);

      const loginRes = await app.inject({
        method: 'POST',
        url: '/v1/admin/session',
        headers: { 'x-forwarded-proto': 'https' },
        payload: { apiKey: STRONG_ADMIN_KEY }
      });
      expect(loginRes.statusCode).toBe(200);
      const setCookie = loginRes.headers['set-cookie'];
      const cookiePair = (Array.isArray(setCookie) ? setCookie[0] : String(setCookie)).split(';')[0];
      const byCookie = await app.inject({
        method: 'GET',
        url: '/v1/ops/health',
        headers: {
          cookie: cookiePair,
          'x-forwarded-proto': 'https'
        }
      });
      expect(byCookie.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('T6: en producción rechaza OPS_READONLY_TOKEN débil (<32 chars) o con placeholder al arrancar', async () => {
    for (const badToken of [
      'short-token-123',
      'changeme-ops-readonly-token-1234567890',
      'dev-ops-readonly-token-123456789012345'
    ]) {
      await expect(
        buildApp({
          db: makeMockDb(),
          env: {
            ...PROD_BASE_ENV,
            OPS_READONLY_TOKEN: badToken
          }
        })
      ).rejects.toThrow(/OPS_READONLY_TOKEN/);
    }
  });

  it('T7: en producción arranca OK con OPS_READONLY_TOKEN fuerte (>=32 chars sin placeholders)', async () => {
    const app = await buildApp({
      db: makeMockDb(),
      env: {
        ...PROD_BASE_ENV,
        OPS_READONLY_TOKEN: STRONG_OPS_TOKEN
      }
    });
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/ops/health',
        headers: {
          authorization: `Bearer ${STRONG_OPS_TOKEN}`,
          'x-forwarded-proto': 'https'
        }
      });
      expect(res.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});
