import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { DbExecutor } from '../src/db/pool.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const TEST_ADMIN_KEY = 'test-ops-dashboard-key-2026';

function readOpsFile(name: string): string {
  return readFileSync(`${publicDir}ops/${name}`, 'utf8');
}

describe('Panel /ops', () => {
  it('la página existe, no se indexa y muestra las cinco áreas exigidas', () => {
    const html = readOpsFile('index.html');
    expect(html).toContain('<html lang="es">');
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(html).toContain('id="ops-health"');
    expect(html).toContain('id="ops-metrics"');
    expect(html).toContain('id="ops-reports"');
    expect(html).toContain('id="ops-blocked"');
    expect(html).toContain('id="ops-rides"');
    expect(html).toContain('id="ops-key"');
    expect(html).not.toContain('rbs-dev-admin-secret-key-2026');
  });

  it('usa auto-refresh de 30 s, botones de moderación y sin datos demo', () => {
    const js = readOpsFile('app.js');
    expect(js).toContain('REFRESH_MS = 30000');
    expect(js).toContain('setInterval(refreshAll, REFRESH_MS)');
    expect(js).toContain('/v1/ops/health');
    expect(js).toContain('/v1/ops/metrics');
    expect(js).toContain('/v1/ops/ugc/reports');
    expect(js).toContain('/v1/ops/ugc/blocked');
    expect(js).toContain('/v1/ops/rides/public');
    expect(js).toContain('data-action="approve"');
    expect(js).toContain('data-action="reject"');
    expect(js).toContain('data-action="block_user"');
    expect(js).toContain('data-action="unblock"');
    expect(js).toContain('SIN CONEXIÓN CON EL BACKEND / DATOS NO DISPONIBLES');
  });

  it('excluye /ops del sitemap de motores de búsqueda sin tocar /admin', () => {
    const robots = readFileSync(`${publicDir}robots.txt`, 'utf8');
    expect(robots).toContain('Disallow: /admin');
    expect(robots).toContain('Disallow: /ops');
  });

  it('sirve la página /ops/ con CSS y JS propios', async () => {
    const db: DbExecutor = {
      async query() { return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] }; },
      async end() {}
    };
    const app = await buildApp({ db, env: { ADMIN_API_KEY: TEST_ADMIN_KEY } });
    await app.ready();
    try {
      const page = await app.inject({ method: 'GET', url: '/ops/' });
      expect(page.statusCode).toBe(200);
      expect(page.headers['content-type']).toContain('text/html');
      expect(page.body).toContain('id="ops-health"');
      const script = await app.inject({ method: 'GET', url: '/ops/app.js' });
      expect(script.statusCode).toBe(200);
      const styles = await app.inject({ method: 'GET', url: '/ops/styles.css' });
      expect(styles.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});
