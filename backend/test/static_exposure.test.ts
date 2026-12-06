import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import type { DbExecutor } from '../src/db/pool.js';

describe('Exposición de assets estáticos y /soportAdminrbs/* (6a Opción A)', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const db: DbExecutor = {
      async query() {
        return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] };
      },
      async end() {}
    };
    app = await buildApp({ db, env: { NODE_ENV: 'test', ADMIN_API_KEY: 'test-static-key-2026' } });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('bloquea con 404 en raíz todos los assets exclusivos de admin e internos (incl. prefijo /js/admin/)', async () => {
    const blocked = [
      '/css/admin.css',
      '/js/api.js',
      '/js/charts.js',
      '/js/admin/main.js',
      '/js/admin/devices.js',
      '/js/admin/cualquier-cosa.js',
      '/downloads/README.md',
      '/admin',
      '/admin/',
      '/admin//',
      '/admin.html'
    ];

    for (const url of blocked) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, `${url} debe devolver 404`).toBe(404);
    }
  });

  it('bloquea path traversal, encoding y null-byte sin filtrar contenido del archivo', async () => {
    const traversalBlocked = [
      '/js/../js/admin/main.js',
      '/js/%2e%2e/js/admin/main.js',
      '/js/admin/..%2Fapi.js',
      '/js%2Fadmin%2Fmain.js',
      '/js/admin/../admin.css'
    ];
    for (const url of traversalBlocked) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, `${url} debe devolver 404`).toBe(404);
    }

    // Traversal hacia recurso público compartido (/js/lib/dom.js) -> 200
    const publicTraversal = await app.inject({ method: 'GET', url: '/js/admin/../lib/dom.js' });
    expect(publicTraversal.statusCode).toBe(200);

    // Traversal en parámetro :filename bajo /soportAdminrbs/js/admin/ -> 400 INVALID_ASSET_NAME
    const adminParamTraversal = await app.inject({
      method: 'GET',
      url: '/soportAdminrbs/js/admin/..%2Fapi.js'
    });
    expect(adminParamTraversal.statusCode).toBe(400);
    expect(adminParamTraversal.json().error).toBe('INVALID_ASSET_NAME');

    // Null byte -> 400 INVALID_PATH y el body NO filtra el contenido de main.js
    const nullByte = await app.inject({
      method: 'GET',
      url: '/js/admin/main.js%00'
    });
    expect(nullByte.statusCode).toBe(400);
    expect(nullByte.json().error).toBe('INVALID_PATH');
    expect(nullByte.body).not.toContain('openAdminLoginModal');
    expect(nullByte.body).not.toContain('initOpsControls');
    expect(nullByte.body).not.toContain('adminApi');
  });

  it('sirve con 200 los assets del panel bajo /soportAdminrbs/*', async () => {
    const allowedAdminAssets = [
      '/soportAdminrbs',
      '/soportAdminrbs/',
      '/soportAdminrbs/css/admin.css',
      '/soportAdminrbs/js/api.js',
      '/soportAdminrbs/js/charts.js',
      '/soportAdminrbs/js/admin/main.js',
      '/soportAdminrbs/js/admin/devices.js',
      '/soportAdminrbs/js/lib/dom.js'
    ];

    for (const url of allowedAdminAssets) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, `${url} debe devolver 200`).toBe(200);
    }
  });

  it('mantiene públicos con 200 todos los assets compartidos y páginas públicas en raíz', async () => {
    const publicRoutes = [
      '/css/tokens.css',
      '/js/lib/dom.js',
      '/js/lib/http.js',
      '/js/lib/modal.js',
      '/js/landing.js',
      '/js/soporte.js',
      '/js/rodada.js',
      '/js/ops-redirect.js',
      '/downloads/ruta-biker-sync.apk',
      '/',
      '/soporte',
      '/ops/'
    ];

    for (const url of publicRoutes) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, `${url} debe devolver 200`).toBe(200);
    }
  });
});
