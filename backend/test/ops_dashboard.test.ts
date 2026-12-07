import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { issueSessionToken } from '../src/lib/auth.js';
import type { DbExecutor } from '../src/db/pool.js';
import { loginAdminAsCookie } from './helpers/adminSession.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const TEST_ADMIN_KEY = 'test-ops-dashboard-key-2026';

function readPublicFile(path: string): string {
  return readFileSync(`${publicDir}${path}`, 'utf8');
}

describe('Panel unificado de Operaciones, Backoffice y Soporte', () => {
  it('integra Operaciones, Dispositivos Piloto y design system unificado en /soportAdminrbs sin inline scripts', () => {
    const html = readPublicFile('admin.html');
    expect(html).toContain('data-tab="overview"');
    expect(html).toContain('data-tab="ops"');
    expect(html).toContain('data-tab="devices"');
    expect(html).toContain('id="tab-ops"');
    expect(html).toContain('id="tab-devices"');
    expect(html).toContain('id="ops-health-kpis"');
    expect(html).toContain('id="ops-metrics-kpis"');
    expect(html).toContain('id="ops-alerts-kpis"');
    expect(html).toContain('id="ops-alerts-updated"');
    expect(html).toContain('id="ops-routes-body"');
    expect(html).toContain('id="ops-errors-body"');
    expect(html).toContain('id="ops-errors-count"');
    expect(html).toContain('id="ops-errors-filter"');
    expect(html).toContain('Señales de riesgo');
    expect(html).toContain('id="ops-reports-body"');
    expect(html).toContain('id="ops-blocked-body"');
    expect(html).toContain('id="ops-rides-body"');
    expect(html).toContain('<th>Esperados</th>');
    expect(html).toContain('<th>Inesperados</th>');
    expect(html).toContain('/css/tokens.css');
    expect(html).toContain('/soportAdminrbs/css/admin.css');
    expect(html).toContain('type="module" src="/soportAdminrbs/js/admin/main.js');
    // Strict CSP compliance: zero inline scripts or onclick handlers, zero hardcoded fake KPIs
    expect(html).not.toMatch(/<script(?:\s[^>]*)?>[\s\S]+?<\/script>/i);
    expect(html).not.toContain('onclick=');
    expect(html).not.toContain('rbs-dev-admin-secret-key-2026');
    expect(html).not.toContain('1,420');
    expect(html).not.toContain('$2,960 USD');
  });

  it('usa sesión por cookie HttpOnly + CSRF (sin localStorage), snapshot consolidado ETag y cero innerHTML', () => {
    const apiJs = readPublicFile('js/api.js');
    expect(apiJs).toContain('/v1/admin/session');
    expect(apiJs).toContain("credentials: 'same-origin'");
    expect(apiJs).toContain('encodeURIComponent');
    expect(apiJs).toContain('/v1/ops/snapshot');
    expect(apiJs).toContain('/v1/ops/errors/recent');
    expect(apiJs).toContain('/v1/admin/support/reports/app/${encodeURIComponent(reportId)}/reply');
    expect(apiJs).not.toContain('localStorage.setItem');
    expect(apiJs).not.toContain('admin@rutabikersync.com');

    const opsJs = readPublicFile('js/admin/opsPanel.js');
    expect(opsJs).toContain('getOpsSnapshot');
    expect(opsJs).toContain('notModified');
    expect(opsJs).toContain('visibilitychange');
    expect(opsJs).toContain('patchKeyedRows');
    expect(opsJs).toContain('getRecentOpsErrors');
    expect(opsJs).toContain("getElementById('ops-errors-filter')");
    expect(opsJs).toContain("opsAction: 'approve'");
    expect(opsJs).toContain("opsAction: 'reject'");
    expect(opsJs).toContain("opsAction: 'block_user'");
    expect(opsJs).toContain("opsAction: 'unblock'");
    expect(opsJs).not.toMatch(/\.innerHTML\b/);
    expect(opsJs).not.toContain('window.alert');

    const mainJs = readPublicFile('js/admin/main.js');
    expect(mainJs).toContain("new URLSearchParams(window.location.search).get('tab')");
    expect(mainJs).toContain('setOpsTabActive');
    expect(mainJs).toContain('ArrowDown');
    expect(mainJs).toContain('ArrowUp');
    expect(mainJs).not.toMatch(/\.innerHTML\b/);

    const tablesJs = readPublicFile('js/admin/tables.js');
    const supportJs = readPublicFile('js/admin/support.js');
    expect(supportJs).toContain('replyToAppSupportReport');
    expect(supportJs).toContain('adminReply');
    const devicesJs = readPublicFile('js/admin/devices.js');
    const soporteJs = readPublicFile('js/soporte.js');
    const landingJs = readPublicFile('js/landing.js');
    expect(landingJs).toContain('safeHttpUrl');
    for (const src of [tablesJs, supportJs, devicesJs, soporteJs, landingJs]) {
      expect(src).not.toMatch(/\.innerHTML\b/);
      expect(src).not.toContain('window.alert');
      expect(src).not.toContain('window.confirm');
      expect(src).not.toContain('window.prompt');
    }
  });

  it('/ops/ redirige con script externo (sin inline script) y robots.txt protege rutas privadas', () => {
    expect(existsSync(`${publicDir}ops/app.js`)).toBe(false);
    expect(existsSync(`${publicDir}ops/styles.css`)).toBe(false);
    expect(existsSync(`${publicDir}js/ops-redirect.js`)).toBe(true);
    const redirect = readPublicFile('ops/index.html');
    expect(redirect).toContain('/soportAdminrbs?tab=ops');
    expect(redirect).toContain('/js/ops-redirect.js');
    expect(redirect).not.toMatch(/<script(?:\s[^>]*)?>[\s\S]+?<\/script>/i);
    expect(redirect).toContain('<meta name="robots" content="noindex, nofollow">');
    const robots = readPublicFile('robots.txt');
    expect(robots).toContain('Disallow: /admin');
    expect(robots).toContain('Disallow: /ops');
  });

  it('sirve /soportAdminrbs, /soporte, /ops/ con CSP estricto (sin unsafe-inline en script-src) y excluye /admin', async () => {
    const db: DbExecutor = {
      async query() { return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] }; },
      async end() {}
    };
    const app = await buildApp({ db, env: { ADMIN_API_KEY: TEST_ADMIN_KEY } });
    await app.ready();
    try {
      const supportAdmin = await app.inject({ method: 'GET', url: '/soportAdminrbs' });
      expect(supportAdmin.statusCode).toBe(200);
      expect(supportAdmin.body).toContain('id="tab-ops"');
      const csp = String(supportAdmin.headers['content-security-policy'] ?? '');
      const scriptSrc = csp.split(';').find((d) => d.trim().startsWith('script-src')) ?? '';
      expect(scriptSrc).toContain("'self'");
      expect(scriptSrc).not.toContain("'unsafe-inline'");

      const publicSupport = await app.inject({ method: 'GET', url: '/soporte' });
      expect(publicSupport.statusCode).toBe(200);
      expect(publicSupport.body).toContain('id="public-support-form"');

      const css = await app.inject({ method: 'GET', url: '/soportAdminrbs/css/admin.css' });
      expect(css.statusCode).toBe(200);
      const tokens = await app.inject({ method: 'GET', url: '/css/tokens.css' });
      expect(tokens.statusCode).toBe(200);
      const opsModule = await app.inject({ method: 'GET', url: '/soportAdminrbs/js/admin/opsPanel.js' });
      expect(opsModule.statusCode).toBe(200);

      const redirect = await app.inject({ method: 'GET', url: '/ops/' });
      expect(redirect.statusCode).toBe(200);
      expect(redirect.body).toContain('/soportAdminrbs?tab=ops');

      expect((await app.inject({ method: 'GET', url: '/admin' })).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: '/admin.html' })).statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('renderiza la tabla de últimos eventos de error diferenciando token caducado y pista no verificada', async () => {
    const mod = (await import('../public/js/admin/opsErrors.js')) as {
      describeRecentError: (ev: unknown) => {
        pilot: string;
        pilotDetail: string;
        sourceBadge: { label: string; tone: string } | null;
        method: string;
        route: string;
        status: string;
        statusTone: string;
        reason: string;
        latency: string;
      };
      recentErrorKeys: (errors: unknown[]) => string[];
      recentErrorsQuery: (category: unknown) => Record<string, unknown>;
    };

    const expired = mod.describeRecentError({
      at: '2026-12-04T22:15:00.000Z',
      method: 'GET',
      route: '/v1/invitations/me',
      statusCode: 401,
      category: 'expected',
      errorCode: 'UNAUTHORIZED',
      userId: '11111111-1111-4111-8111-111111111111',
      userSource: 'expired_token',
      userDisplayName: 'Rutero Bikers',
      userEmail: 'omartinezpaz@gmail.com',
      clientIp: '10.0.0.1',
      durationMs: 3
    });
    expect(expired).toMatchObject({
      pilot: 'Rutero Bikers',
      pilotDetail: 'omartinezpaz@gmail.com · 10.0.0.1',
      sourceBadge: { label: 'token caducado', tone: 'pill-grace' },
      method: 'GET',
      route: '/v1/invitations/me',
      status: '401',
      statusTone: 'pill-grace',
      reason: 'UNAUTHORIZED',
      latency: '3 ms'
    });

    const hint = mod.describeRecentError({
      at: '2026-12-04T22:14:00.000Z',
      method: 'GET',
      route: '/v1/groups',
      statusCode: 401,
      category: 'expected',
      errorCode: 'UNAUTHORIZED',
      userId: '22222222-2222-4222-8222-222222222222',
      userSource: 'hint',
      userDisplayName: null,
      userEmail: null,
      clientIp: '10.0.0.2',
      durationMs: 2
    });
    expect(hint.pilot).toBe('22222222-2222-4222-8222-222222222222');
    expect(hint.pilotDetail).toBe('10.0.0.2');
    expect(hint.sourceBadge).toEqual({ label: 'pista no verificada', tone: 'pill-rc' });

    const crash = mod.describeRecentError({ statusCode: 500, category: 'unexpected', userSource: 'none' });
    expect(crash).toMatchObject({ pilot: 'Anónimo', sourceBadge: null, statusTone: 'pill-suspended', reason: '—' });

    // Values stay plain text: markup is never interpreted by the view model.
    const hostile = mod.describeRecentError({ route: '<img src=x onerror=alert(1)>', userDisplayName: '<b>x</b>' });
    expect(hostile.route).toBe('<img src=x onerror=alert(1)>');
    expect(hostile.pilot).toBe('<b>x</b>');

    const dup = { at: 'a', method: 'GET', route: '/r', statusCode: 404 };
    expect(mod.recentErrorKeys([dup, dup, { ...dup, statusCode: 401 }])).toEqual([
      'a|GET|/r|404',
      'a|GET|/r|404#1',
      'a|GET|/r|401'
    ]);

    expect(mod.recentErrorsQuery('')).toEqual({ limit: 50 });
    expect(mod.recentErrorsQuery('unexpected')).toEqual({ category: 'unexpected', limit: 50 });
    expect(mod.recentErrorsQuery('bogus')).toEqual({ limit: 50 });
  });

  it('GET /v1/ops/errors/recent exige ADMIN_API_KEY, captura 401 con token caducado/pista y enriquece piloto', async () => {
    const expiredUid = '11111111-1111-4111-8111-111111111111';
    const hintUid = '22222222-2222-4222-8222-222222222222';
    const db: DbExecutor = {
      async query(sql: string) {
        if (sql.includes('FROM users WHERE id = ANY')) {
          return {
            rows: [
              { id: expiredUid, display_name: 'Rutero Bikers', email: 'omartinezpaz@gmail.com' }
            ],
            command: 'SELECT',
            rowCount: 1,
            oid: 0,
            fields: []
          };
        }
        return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] };
      },
      async end() {}
    };

    const app = await buildApp({
      db,
      env: { AUTH_ALLOW_HEADER_FALLBACK: 'false', ADMIN_API_KEY: TEST_ADMIN_KEY }
    });
    await app.ready();
    try {
      // Sin clave admin -> 401
      const unauth = await app.inject({ method: 'GET', url: '/v1/ops/errors/recent' });
      expect(unauth.statusCode).toBe(401);

      // Disparamos un 401 real con token caducado (firma válida)
      const nowSec = Math.floor(Date.now() / 1000);
      const expired = issueSessionToken(expiredUid, 'access', nowSec - 7200);
      const r1 = await app.inject({
        method: 'GET',
        url: '/v1/invitations/me',
        headers: { authorization: `Bearer ${expired.token}` }
      });
      expect(r1.statusCode).toBe(401);

      // Disparamos un 401 real con token inválido + cabecera pista x-user-id
      const r2 = await app.inject({
        method: 'GET',
        url: '/v1/groups',
        headers: {
          authorization: 'Bearer invalid.signature',
          'x-user-id': hintUid
        }
      });
      expect(r2.statusCode).toBe(401);

      // Consultamos /v1/ops/errors/recent con cookie de sesión admin
      const adminSession = await loginAdminAsCookie(app, TEST_ADMIN_KEY);
      const res = await app.inject({
        method: 'GET',
        url: '/v1/ops/errors/recent?category=expected',
        headers: adminSession.headers()
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.capacity).toBe(50);

      const evExpired = body.errors.find((e: { route: string }) => e.route === '/v1/invitations/me');
      expect(evExpired).toMatchObject({
        method: 'GET',
        statusCode: 401,
        category: 'expected',
        errorCode: 'UNAUTHORIZED',
        userId: expiredUid,
        userSource: 'expired_token',
        userDisplayName: 'Rutero Bikers',
        userEmail: 'omartinezpaz@gmail.com'
      });

      const evHint = body.errors.find((e: { route: string }) => e.route === '/v1/groups');
      expect(evHint).toMatchObject({
        method: 'GET',
        statusCode: 401,
        category: 'expected',
        errorCode: 'UNAUTHORIZED',
        userId: hintUid,
        userSource: 'hint',
        userDisplayName: null,
        userEmail: null
      });

      // Filtro unexpected no incluye los 401
      const unexpectedRes = await app.inject({
        method: 'GET',
        url: '/v1/ops/errors/recent?category=unexpected',
        headers: adminSession.headers()
      });
      expect(unexpectedRes.statusCode).toBe(200);
      expect(unexpectedRes.json().errors).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('patchKeyedRows no duplica filas al refrescar y safeHttpUrl rechaza rutas relativas o esquemas inseguros', async () => {
    const dom = (await import('../public/js/lib/dom.js')) as {
      safeHttpUrl: (v: unknown) => string | null;
      patchKeyedRows: (
        tbody: unknown,
        items: Array<{ id: string; label: string }>,
        keyFn: (it: { id: string }) => string,
        renderRow: (it: { id: string; label: string }) => unknown,
        emptyMessage: string,
        colspan: number
      ) => void;
    };

    expect(dom.safeHttpUrl('https://rutabikersync.com/path')).toBe('https://rutabikersync.com/path');
    expect(dom.safeHttpUrl('http://127.0.0.1:3000/ok')).toBe('http://127.0.0.1:3000/ok');
    expect(dom.safeHttpUrl('not-a-url')).toBeNull();
    expect(dom.safeHttpUrl('/relative/path')).toBeNull();
    expect(dom.safeHttpUrl('//evil.example/x')).toBeNull();
    expect(dom.safeHttpUrl('javascript:alert(1)')).toBeNull();

    // Minimal DOM stub for tbody + row nodes
    const makeRow = (label: string) => {
      const attrs = new Map<string, string>();
      const row = {
        label,
        parent: null as null | { children: unknown[] },
        setAttribute(k: string, v: string) { attrs.set(k, v); },
        getAttribute(k: string) { return attrs.get(k) ?? null; },
        remove() {
          if (!this.parent) return;
          const idx = this.parent.children.indexOf(this);
          if (idx >= 0) this.parent.children.splice(idx, 1);
          this.parent = null;
        }
      };
      return row;
    };
    const tbody = {
      children: [] as Array<ReturnType<typeof makeRow>>,
      insertBefore(node: ReturnType<typeof makeRow>, ref: ReturnType<typeof makeRow> | null) {
        if (node.parent) node.remove();
        node.parent = this;
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx >= 0) this.children.splice(idx, 0, node);
        else this.children.push(node);
      },
      replaceChildren(...nodes: Array<ReturnType<typeof makeRow>>) {
        this.children.splice(0, this.children.length);
        for (const n of nodes) this.insertBefore(n, null);
      }
    };

    const items = [
      { id: 'r1', label: 'Row 1' },
      { id: 'r2', label: 'Row 2' }
    ];
    dom.patchKeyedRows(tbody, items, (x) => x.id, (x) => makeRow(x.label), 'Vacío', 2);
    expect(tbody.children).toHaveLength(2);

    // Calling patchKeyedRows repeatedly with fresh row nodes must replace, never append duplicates
    dom.patchKeyedRows(tbody, items, (x) => x.id, (x) => makeRow(`${x.label} v2`), 'Vacío', 2);
    dom.patchKeyedRows(tbody, items, (x) => x.id, (x) => makeRow(`${x.label} v3`), 'Vacío', 2);
    expect(tbody.children).toHaveLength(2);
    expect(tbody.children.map((r) => r.label)).toEqual(['Row 1 v3', 'Row 2 v3']);
  });
});
