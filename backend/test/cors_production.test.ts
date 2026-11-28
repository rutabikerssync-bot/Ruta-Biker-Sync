import { afterAll, describe, expect, it } from 'vitest';
import { newDb } from 'pg-mem';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';

const PROD_ENV: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  ADMIN_API_KEY: 'test-admin-key-cors-2026',
  AUTH_TOKEN_ACTIVE_KID: 'k1',
  AUTH_TOKEN_KEYS_JSON: JSON.stringify({ k1: 'x'.repeat(48) })
};

async function makeApp(extraEnv: Record<string, string> = {}): Promise<FastifyInstance> {
  const mem = newDb();
  const pgAdapter = mem.adapters.createPg();
  const pool = new pgAdapter.Pool();
  const app = await buildApp({
    db: pool,
    logger: false,
    env: { ...PROD_ENV, ...extraEnv } as NodeJS.ProcessEnv
  });
  await app.ready();
  return app;
}

async function corsResponse(app: FastifyInstance, origin?: string) {
  const res = await app.inject({
    method: 'GET',
    url: '/health',
    headers: origin ? { origin } : {}
  });
  return {
    statusCode: res.statusCode,
    allowOrigin: res.headers['access-control-allow-origin']
  };
}

describe('P2 — CORS restringido en producción', () => {
  const apps: FastifyInstance[] = [];

  afterAll(async () => {
    for (const app of apps) await app.close();
  });

  async function openApp(extraEnv: Record<string, string> = {}) {
    const app = await makeApp(extraEnv);
    apps.push(app);
    return app;
  }

  it('1. permite por defecto solo el origen productivo de Render', async () => {
    const app = await openApp();

    const allowed = await corsResponse(app, 'https://ruta-biker-sync.onrender.com');
    expect(allowed.statusCode).toBe(200);
    expect(allowed.allowOrigin).toBe('https://ruta-biker-sync.onrender.com');

    const blocked = await corsResponse(app, 'https://sitio-malicioso.example');
    expect(blocked.statusCode).toBe(200);
    expect(blocked.allowOrigin).toBeUndefined();
  });

  it('2. respeta CORS_ALLOWED_ORIGINS cuando se configura', async () => {
    const app = await openApp({
      CORS_ALLOWED_ORIGINS: 'https://panel.ejemplo.com, https://otro.ejemplo.com'
    });

    const allowed = await corsResponse(app, 'https://panel.ejemplo.com');
    expect(allowed.allowOrigin).toBe('https://panel.ejemplo.com');

    const secondAllowed = await corsResponse(app, 'https://otro.ejemplo.com');
    expect(secondAllowed.allowOrigin).toBe('https://otro.ejemplo.com');

    const notConfigured = await corsResponse(app, 'https://ruta-biker-sync.onrender.com');
    expect(notConfigured.allowOrigin).toBeUndefined();
  });

  it('3. no restringe CORS fuera de producción', async () => {
    const app = await openApp({ NODE_ENV: 'development' });
    const res = await corsResponse(app, 'https://cualquier-origen.example');
    expect(res.statusCode).toBe(200);
    expect(res.allowOrigin).toBe('https://cualquier-origen.example');
  });

  it('4. las peticiones sin Origin (app nativa) siguen funcionando', async () => {
    const app = await openApp();
    const res = await corsResponse(app);
    expect(res.statusCode).toBe(200);
    expect(res.allowOrigin).toBeUndefined();
  });
});
