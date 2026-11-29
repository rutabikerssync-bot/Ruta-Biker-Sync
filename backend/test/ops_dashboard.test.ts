import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { DbExecutor } from '../src/db/pool.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const TEST_ADMIN_KEY = 'test-ops-dashboard-key-2026';

function readPublicFile(path: string): string {
  return readFileSync(`${publicDir}${path}`, 'utf8');
}

describe('Panel unificado de Operaciones', () => {
  it('integra Operaciones en /soportAdminrbs con el design system existente', () => {
    const html = readPublicFile('admin.html');
    expect(html).toContain('data-tab="ops"');
    expect(html).toContain('id="tab-ops"');
    expect(html).toContain('id="ops-health-kpis"');
    expect(html).toContain('id="ops-metrics-kpis"');
    expect(html).toContain('id="ops-alerts-kpis"');
    expect(html).toContain('id="ops-alerts-updated"');
    expect(html).toContain('id="ops-routes-body"');
    expect(html).toContain('Señales de riesgo');
    expect(html).toContain('id="ops-reports-body"');
    expect(html).toContain('id="ops-blocked-body"');
    expect(html).toContain('id="ops-rides-body"');
    expect(html).toContain('class="table-card"');
    expect(html).toContain('class="data-table"');
    expect(html).toContain('class="kpi-grid"');
    expect(html).toContain('./css/admin.css');
    expect(html).toContain('./js/ops.js');
    expect(html.indexOf('./js/ops.js')).toBeLessThan(html.indexOf('./js/admin.js'));
    expect(html).not.toContain('rbs-dev-admin-secret-key-2026');
  });

  it('usa la misma clave del admin, auto-refresh de 30 s y sin datos demo', () => {
    const js = readPublicFile('js/ops.js');
    expect(js).toContain("const REFRESH_MS = 30000");
    expect(js).toContain('setInterval(refreshAll, REFRESH_MS)');
    expect(js).toContain("localStorage.getItem('rbs_admin_key')");
    expect(js).toContain('window.AdminApi');
    expect(js).toContain('/v1/ops/health');
    expect(js).toContain('/v1/ops/metrics');
    expect(js).toContain('/v1/ops/alerts');
    expect(js).toContain('function renderAlerts(data)');
    expect(js).toContain('/v1/ops/ugc/reports');
    expect(js).toContain('/v1/ops/ugc/blocked');
    expect(js).toContain('/v1/ops/rides/public');
    expect(js).toContain('data-ops-action="approve"');
    expect(js).toContain('data-ops-action="reject"');
    expect(js).toContain('data-ops-action="block_user"');
    expect(js).toContain('data-ops-action="unblock"');
    expect(js).toContain('SIN CONEXIÓN CON EL BACKEND / DATOS NO DISPONIBLES');
  });

  it('carga la pestaña ops desde query param sin duplicar intervals', () => {
    const adminJs = readPublicFile('js/admin.js');
    expect(adminJs).toContain("new URLSearchParams(window.location.search).get('tab')");
    expect(adminJs).toContain("requestedTab === 'ops'");
    expect(adminJs).toContain("window.switchTab('ops')");
    expect(adminJs).toContain("targetTab === 'ops' && window.OpsPanel");
    expect(adminJs).toContain("window.OpsPanel.mount('ops')");
    const opsJs = readPublicFile('js/ops.js');
    expect(opsJs).toContain('if (!timer) timer = setInterval(refreshAll, REFRESH_MS)');
  });

  it('/ops/ redirige al panel unificado y ya no mantiene estilos propios', async () => {
    expect(existsSync(`${publicDir}ops/app.js`)).toBe(false);
    expect(existsSync(`${publicDir}ops/styles.css`)).toBe(false);
    const redirect = readPublicFile('ops/index.html');
    expect(redirect).toContain('/soportAdminrbs?tab=ops');
    expect(redirect).toContain('<meta name="robots" content="noindex, nofollow">');
    const robots = readPublicFile('robots.txt');
    expect(robots).toContain('Disallow: /admin');
    expect(robots).toContain('Disallow: /ops');
  });

  it('sirve /soportAdminrbs y /ops/ con el mismo contenido y excluye /admin', async () => {
    const db: DbExecutor = {
      async query() { return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] }; },
      async end() {}
    };
    const app = await buildApp({ db, env: { ADMIN_API_KEY: TEST_ADMIN_KEY } });
    await app.ready();
    try {
      const support = await app.inject({ method: 'GET', url: '/soportAdminrbs' });
      expect(support.statusCode).toBe(200);
      expect(support.body).toContain('id="tab-ops"');
      const css = await app.inject({ method: 'GET', url: '/css/admin.css' });
      expect(css.statusCode).toBe(200);
      const opsJs = await app.inject({ method: 'GET', url: '/js/ops.js' });
      expect(opsJs.statusCode).toBe(200);
      const redirect = await app.inject({ method: 'GET', url: '/ops/' });
      expect(redirect.statusCode).toBe(200);
      expect(redirect.body).toContain('/soportAdminrbs?tab=ops');
      expect((await app.inject({ method: 'GET', url: '/admin' })).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: '/admin.html' })).statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
