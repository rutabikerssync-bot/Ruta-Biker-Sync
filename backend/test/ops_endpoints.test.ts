import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createPgPool, runMigrations, type DbExecutor } from '../src/db/pool.js';
import { annotatePublicRide } from '../src/lib/ops.js';
import { loginAdminAsCookie } from './helpers/adminSession.js';

const TEST_ADMIN_KEY = 'test-ops-admin-key-2026';
const TEST_OPS_TOKEN = 'test-ops-readonly-token-1234567890abcdef';
const TEST_DB_URL = process.env.PG_TEST_URL ?? 'postgresql://rbs:rbs_dev_password@127.0.0.1:5433/rbs_test';

let adminCookieHeaders: Record<string, string> = {};

function headers(key?: string): Record<string, string> {
  if (!key) return {};
  if (key === TEST_ADMIN_KEY) return { ...adminCookieHeaders };
  return { 'x-admin-key': key };
}

describe('Módulo Ops — /v1/ops/*', () => {
  let db: DbExecutor;
  let app: FastifyInstance;
  let groupId: string;
  let leaderId: string;
  let reporterId: string;
  let reportedId: string;
  let reportApproveId: string;
  let reportBlockId: string;
  let reportAlertId: string;
  let sosEventId: string;
  let rateLimitEventId: string;
  let supportTicketId: string;

  beforeAll(async () => {
    // Misma salvaguarda que createPgPool: cualquier BD de pruebas salvo la principal "rbs".
    const dbName = new URL(TEST_DB_URL).pathname.replace(/^\//, '');
    if (!dbName.startsWith('rbs_test')) {
      throw new Error(`[ops test] PG_TEST_URL debe apuntar a una BD rbs_test*, no a "${dbName}"`);
    }
    db = createPgPool(TEST_DB_URL);
    await db.query('SELECT 1');
    await runMigrations(db);

    groupId = randomUUID();
    leaderId = randomUUID();
    reporterId = randomUUID();
    reportedId = randomUUID();
    reportApproveId = randomUUID();
    reportBlockId = randomUUID();
    reportAlertId = randomUUID();
    sosEventId = randomUUID();
    rateLimitEventId = randomUUID();
    supportTicketId = randomUUID();
    const suffix = Date.now().toString(36);
    const groupName = `ops test ${suffix}`;

    await db.query(
      `INSERT INTO users (id, email, display_name, country_code, account_type, status)
       VALUES ($1, $2, $3, 'MX', 'leader', 'active'),
              ($4, $5, $6, 'MX', 'member', 'active'),
              ($7, $8, $9, 'MX', 'member', 'active')`,
      [
        leaderId, `ops-leader-${suffix}@test.invalid`, 'Líder Ops',
        reporterId, `ops-reporter-${suffix}@test.invalid`, 'Reportador Ops',
        reportedId, `ops-reported-${suffix}@test.invalid`, 'Reportado Ops'
      ]
    );
    await db.query(
      `INSERT INTO groups (id, country_code, name, name_normalized, logo_phash, principal_leader)
       VALUES ($1, 'MX', $2, $2, $3, $4)`,
      [groupId, groupName, Buffer.alloc(8), leaderId]
    );
    await db.query(
      `INSERT INTO moderation_reports (id, reporter, reported, group_id, reason, state, created_at)
       VALUES ($1, $2, $3, $4, 'abuse', 'open', now()),
              ($5, $2, $3, $4, 'harassment', 'escalated', now() - interval '25 hours')`,
      [reportApproveId, reporterId, reportedId, groupId, reportBlockId]
    );
    await db.query(
      `INSERT INTO moderation_reports (id, reporter, reported, group_id, reason, state, created_at)
       VALUES ($1, $2, $3, $4, 'dangerous', 'reviewing', now() - interval '3 hours')`,
      [reportAlertId, reporterId, reportedId, groupId]
    );
    await db.query(
      `INSERT INTO sos_events (id, user_id, latitude, longitude, status, created_at)
       VALUES ($1, $2, 19.43, -99.13, 'active', now())`,
      [sosEventId, leaderId]
    );
    await db.query(
      `INSERT INTO rate_limit_events (id, scope, ip, user_id, created_at)
       VALUES ($1, 'auth', '203.0.113.77', NULL, now())`,
      [rateLimitEventId]
    );
    await db.query(
      `INSERT INTO support_tickets (id, user_id, subject, category, priority, status, created_at, updated_at)
       VALUES ($1, $2, 'SOS sin respuesta', 'safety_sos', 'critical', 'open', now() - interval '25 hours', now() - interval '25 hours')`,
      [supportTicketId, leaderId]
    );

    app = await buildApp({
      db,
      env: { ...process.env, ADMIN_API_KEY: TEST_ADMIN_KEY, OPS_READONLY_TOKEN: TEST_OPS_TOKEN, NODE_ENV: 'test' }
    });
    await app.ready();
    adminCookieHeaders = (await loginAdminAsCookie(app, TEST_ADMIN_KEY)).headers();
  });

  afterAll(async () => {
    if (app) await app.close();
    if (db) {
      await db.query(`DELETE FROM moderation_reports WHERE group_id = $1`, [groupId]);
      await db.query(`DELETE FROM admin_audit_logs WHERE target_id = ANY($1::text[])`, [
        [reporterId, reportedId, reportApproveId, reportBlockId, reportAlertId]
      ]);
      await db.query(`DELETE FROM support_tickets WHERE id = $1`, [supportTicketId]);
      await db.query(`DELETE FROM rate_limit_events WHERE id = $1`, [rateLimitEventId]);
      await db.query(`DELETE FROM sos_events WHERE id = $1`, [sosEventId]);
      await db.query(`DELETE FROM groups WHERE id = $1`, [groupId]);
      await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[leaderId, reporterId, reportedId]]);
      await db.end();
    }
  });

  // Se construye dentro del test: los ids se asignan en beforeAll, no al declarar el describe.
  const protectedRoutes = (): Array<{ method: 'GET' | 'POST'; url: string; body?: unknown }> => [
    { method: 'GET', url: '/v1/ops/health' },
    { method: 'GET', url: '/v1/ops/metrics' },
    { method: 'GET', url: '/v1/ops/alerts' },
    { method: 'GET', url: '/v1/ops/ugc/reports' },
    { method: 'POST', url: `/v1/ops/ugc/reports/${reportApproveId}/resolve`, body: { action: 'approve' } },
    { method: 'GET', url: '/v1/ops/ugc/blocked' },
    { method: 'POST', url: '/v1/ops/ugc/block', body: { userId: reportedId, reason: 'Contenido inapropiado' } },
    { method: 'POST', url: '/v1/ops/ugc/unblock', body: { userId: reportedId } },
    { method: 'GET', url: '/v1/ops/rides/public' }
  ];

  it('protege TODAS las rutas /v1/ops/* con ADMIN_API_KEY', async () => {
    const routes = protectedRoutes();
    for (let i = 0; i < routes.length; i += 1) {
      const route = routes[i];
      expect(route.url, 'la ruta no debe contener ids sin inicializar').not.toContain('undefined');
      const probeIp = `198.51.100.${i + 10}`;
      const withoutKey = await app.inject({
        method: route.method,
        url: route.url,
        remoteAddress: probeIp,
        payload: route.body as object
      });
      expect(withoutKey.statusCode, route.url).toBe(401);
      expect(withoutKey.json().error).toBe('UNAUTHORIZED_OPS');

      const withWrongKey = await app.inject({
        method: route.method,
        url: route.url,
        remoteAddress: probeIp,
        headers: headers('clave-erronea'),
        payload: route.body as object
      });
      expect(withWrongKey.statusCode, route.url).toBe(401);
    }
  });

  it('acepta cookie HttpOnly y Bearer OPS_READONLY_TOKEN, y rechaza x-admin-key y Bearer ADMIN_API_KEY', async () => {
    const byCookie = await app.inject({ method: 'GET', url: '/v1/ops/health', headers: headers(TEST_ADMIN_KEY) });
    expect(byCookie.statusCode).toBe(200);
    const byOpsBearer = await app.inject({
      method: 'GET',
      url: '/v1/ops/health',
      headers: { authorization: `Bearer ${TEST_OPS_TOKEN}` }
    });
    expect(byOpsBearer.statusCode).toBe(200);
    const byLegacyHeader = await app.inject({
      method: 'GET',
      url: '/v1/ops/health',
      headers: { 'x-admin-key': TEST_ADMIN_KEY }
    });
    expect(byLegacyHeader.statusCode).toBe(401);
    const byAdminBearer = await app.inject({
      method: 'GET',
      url: '/v1/ops/health',
      headers: { authorization: `Bearer ${TEST_ADMIN_KEY}` }
    });
    expect(byAdminBearer.statusCode).toBe(401);
  });

  it('health devuelve DB, pool, uptime, versión y 200 cuando todo está bien', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/ops/health', headers: headers(TEST_ADMIN_KEY) });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('ok');
    expect(body.checks.db).toBe('ok');
    expect(body.checks.redis.status).toBe('not_applicable');
    expect(body.uptimeSeconds).toBeGreaterThanOrEqual(0);
    expect(typeof body.version).toBe('string');
    if (body.checks.pool.status === 'ok') {
      expect(body.checks.pool.withinLimit).toBe(true);
      expect(body.checks.pool.total).toBeLessThanOrEqual(body.checks.pool.configuredMax);
    }
  });

  it('health devuelve 503 cuando la BD falla', async () => {
    const brokenDb: DbExecutor = {
      async query() { throw new Error('DB caída'); },
      async end() {}
    };
    const brokenApp = await buildApp({ db: brokenDb, env: { ADMIN_API_KEY: TEST_ADMIN_KEY } });
    await brokenApp.ready();
    try {
      const res = await brokenApp.inject({ method: 'GET', url: '/v1/ops/health', headers: headers(TEST_ADMIN_KEY) });
      expect(res.statusCode).toBe(503);
      expect(res.json().status).toBe('degraded');
      expect(res.json().checks.db).toBe('error');
    } finally {
      await brokenApp.close();
    }
  });

  it('métricas devuelve p95/p99 y error rate reales de las peticiones observadas', async () => {
    await app.inject({ method: 'GET', url: '/health' });
    await app.inject({ method: 'GET', url: '/v1/ops/metrics', headers: headers(TEST_ADMIN_KEY) });
    const res = await app.inject({ method: 'GET', url: '/v1/ops/metrics', headers: headers(TEST_ADMIN_KEY) });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.latencyMs.samples).toBeGreaterThan(0);
    expect(body.latencyMs.p95).toBeGreaterThan(0);
    expect(body.latencyMs.p99).toBeGreaterThanOrEqual(body.latencyMs.p95);
    expect(body.requests.lastMinute).toBeGreaterThan(0);
    expect(body.requests.errorRatePctLastMinute).toBeGreaterThanOrEqual(0);
    expect(body.requests.unexpectedErrorsLastMinute).toBe(0);
    expect(body.requests.unexpectedErrorRatePctLastMinute).toBe(0);
    expect(typeof body.uptimeSeconds).toBe('number');
  });

  it('no cuenta 401/403/404 como error rate y sí cuenta las respuestas 5xx', async () => {
    let dbDown = false;
    const stubDb: DbExecutor = {
      async query() {
        if (dbDown) throw new Error('DB caída de prueba');
        return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] };
      },
      async end() {}
    };
    const isolated = await buildApp({ db: stubDb, env: { ADMIN_API_KEY: TEST_ADMIN_KEY } });
    await isolated.ready();
    try {
      await isolated.inject({ method: 'GET', url: '/health' }); // 200 OK
      await isolated.inject({ method: 'GET', url: '/v1/ops/metrics' }); // 401 UNAUTHORIZED_OPS
      await isolated.inject({ method: 'GET', url: '/admin' }); // 404 NOT_FOUND
      dbDown = true;
      await isolated.inject({ method: 'GET', url: '/v1/ops/health', headers: headers(TEST_ADMIN_KEY) }); // 503
      const res = await isolated.inject({
        method: 'GET',
        url: '/v1/ops/metrics',
        headers: headers(TEST_ADMIN_KEY)
      });
      const body = res.json();

      expect(body.requests.lastMinute).toBe(4);
      expect(body.requests.expectedErrorsLastMinute).toBe(2);
      expect(body.requests.expectedErrorRatePctLastMinute).toBe(50);
      expect(body.requests.unexpectedErrorsLastMinute).toBe(1);
      expect(body.requests.unexpectedErrorRatePctLastMinute).toBe(25);
      expect(body.requests.errorRatePctLastMinute).toBe(25);
      expect(body.byRoute.find((route: { route: string }) => route.route === '/v1/ops/health')).toMatchObject({
        unexpectedErrors: 1,
        failed: 1
      });
    } finally {
      await isolated.close();
    }
  });

  it('alertas expone señales reales de riesgo y rutas observadas', async () => {
    await app.inject({ method: 'GET', url: '/v1/ops/rides/public', headers: headers(TEST_ADMIN_KEY) });
    const res = await app.inject({ method: 'GET', url: '/v1/ops/alerts', headers: headers(TEST_ADMIN_KEY) });
    expect(res.statusCode).toBe(200);
    const body = res.json();

    expect(body.sos.active).toBeGreaterThanOrEqual(1);
    expect(
      body.sos.avgResolutionMinutesLast24h === null || typeof body.sos.avgResolutionMinutesLast24h === 'number'
    ).toBe(true);

    expect(body.rateLimit.windowMinutes).toBe(60);
    expect(body.rateLimit.eventsLastHour).toBeGreaterThanOrEqual(1);
    expect(body.rateLimit.byScope.map((s: { scope: string }) => s.scope)).toContain('auth');
    expect(body.rateLimit.topIps.map((s: { ip: string }) => s.ip)).toContain('203.0.113.77');

    expect(body.ugcSla.slaHours).toBe(24);
    expect(body.ugcSla.pendingCount).toBeGreaterThanOrEqual(1);
    expect(body.ugcSla.oldestPendingHours).toBeGreaterThan(24);
    expect(body.ugcSla.resolvedLast30d).toBeGreaterThanOrEqual(0);

    expect(body.support.criticalOpen).toBeGreaterThanOrEqual(1);
    expect(body.support.unansweredOver24h).toBeGreaterThanOrEqual(1);
    expect(body.support.oldestUnansweredHours).toBeGreaterThan(24);

    expect(body.routes.some((route: { route: string }) => route.route === '/v1/ops/rides/public')).toBe(true);
  });

  it('lista reportes pendientes y marca los que exceden 24 h', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/ops/ugc/reports?limit=50', headers: headers(TEST_ADMIN_KEY) });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.slaHours).toBe(24);
    const ids = body.reports.map((report: { id: string }) => report.id);
    expect(ids).toContain(reportApproveId);
    expect(ids).toContain(reportBlockId);
    const overdue = body.reports.find((report: { id: string }) => report.id === reportBlockId);
    expect(overdue.overdue).toBe(true);
    expect(body.overdueCount).toBeGreaterThanOrEqual(1);
  });

  it('resuelve un reporte (aprobar) y rechaza resolverlo dos veces', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/v1/ops/ugc/reports/${reportApproveId}/resolve`,
      headers: headers(TEST_ADMIN_KEY),
      payload: { action: 'approve', notes: 'Contenido conforme' }
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ success: true, action: 'approve', state: 'dismissed' });
    const again = await app.inject({
      method: 'POST',
      url: `/v1/ops/ugc/reports/${reportApproveId}/resolve`,
      headers: headers(TEST_ADMIN_KEY),
      payload: { action: 'reject' }
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('REPORT_ALREADY_RESOLVED');
  });

  it('resuelve bloqueando al usuario, lo lista y lo desbloquea', async () => {
    const resolved = await app.inject({
      method: 'POST',
      url: `/v1/ops/ugc/reports/${reportBlockId}/resolve`,
      headers: headers(TEST_ADMIN_KEY),
      payload: { action: 'block_user', notes: 'Acoso confirmado' }
    });
    expect(resolved.statusCode).toBe(200);
    expect(resolved.json().blockedUserId).toBe(reportedId);

    const listed = await app.inject({ method: 'GET', url: '/v1/ops/ugc/blocked', headers: headers(TEST_ADMIN_KEY) });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().blocked.map((user: { id: string }) => user.id)).toContain(reportedId);

    const unblocked = await app.inject({
      method: 'POST',
      url: '/v1/ops/ugc/unblock',
      headers: headers(TEST_ADMIN_KEY),
      payload: { userId: reportedId, notes: 'Revisión completada' }
    });
    expect(unblocked.statusCode).toBe(200);
    const after = await app.inject({ method: 'GET', url: '/v1/ops/ugc/blocked', headers: headers(TEST_ADMIN_KEY) });
    expect(after.json().blocked.map((user: { id: string }) => user.id)).not.toContain(reportedId);
  });

  it('bloquea y desbloquea directamente desde /ops con auditoría', async () => {
    const blocked = await app.inject({
      method: 'POST',
      url: '/v1/ops/ugc/block',
      headers: headers(TEST_ADMIN_KEY),
      payload: { userId: reportedId, reason: 'Contenido inapropiado reportado' }
    });
    expect(blocked.statusCode).toBe(200);
    expect(blocked.json()).toMatchObject({ success: true, blocked: true });
    const audit = await db.query(
      `SELECT count(*)::int AS count FROM admin_audit_logs
       WHERE action = 'UGC_USER_BLOCKED' AND target_id = $1`,
      [reportedId]
    );
    expect(Number(audit.rows[0].count)).toBeGreaterThan(0);

    const unblocked = await app.inject({
      method: 'POST',
      url: '/v1/ops/ugc/unblock',
      headers: headers(TEST_ADMIN_KEY),
      payload: { userId: reportedId }
    });
    expect(unblocked.statusCode).toBe(200);
  });

  it('valida el cuerpo de las acciones de moderación', async () => {
    const badAction = await app.inject({
      method: 'POST',
      url: `/v1/ops/ugc/reports/${reportApproveId}/resolve`,
      headers: headers(TEST_ADMIN_KEY),
      payload: { action: 'delete_everything' }
    });
    expect(badAction.statusCode).toBe(400);
    const badBlock = await app.inject({
      method: 'POST',
      url: '/v1/ops/ugc/block',
      headers: headers(TEST_ADMIN_KEY),
      payload: { userId: 'no-es-un-uuid', reason: 'corto' }
    });
    expect(badBlock.statusCode).toBe(400);
  });

  it('marca rodadas públicas con contenido objetable para revisión manual', () => {
    const flagged = annotatePublicRide({ title: 'Rodada para matar al grupo', description: null });
    expect(flagged.requiresReview).toBe(true);
    expect(flagged.matchedFields).toContain('title');
    const clean = annotatePublicRide({ title: 'Rodada al volcán', description: null });
    expect(clean.requiresReview).toBe(false);
  });

  it('el endpoint de rodadas públicas responde con clave válida', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/ops/rides/public?limit=10', headers: headers(TEST_ADMIN_KEY) });
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.json().rides)).toBe(true);
  });
});
