import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createPgPool, runMigrations, type DbExecutor } from '../src/db/pool.js';
import { issueSessionToken } from '../src/lib/auth.js';
import { replyToAppSupportReport } from '../src/lib/admin.js';
import { toEd25519PublicKey } from '../src/lib/credentials.js';
import { renderRideDetailHtml } from '../src/lib/publicRidesPage.js';
import { computeSosBoundingBoxDeltas } from '../src/lib/sosRoutes.js';
import { loginAdminAsCookie } from './helpers/adminSession.js';

const TEST_DB_URL =
  process.env.PG_TEST_URL ?? 'postgresql://rbs:rbs_dev_password@127.0.0.1:5433/rbs_test';
const TEST_ADMIN_KEY = 'audit-endpoints-admin-key-2026';

describe('Backend Audit — Telemetry, Admin Support, Ops & SOS Fixes', () => {
  let db: DbExecutor;
  let app: FastifyInstance;

  const createdUserIds: string[] = [];
  const createdGroupIds: string[] = [];
  const createdReportIds: string[] = [];
  const createdSosIds: string[] = [];
  const createdSupportReportIds: string[] = [];

  beforeAll(async () => {
    db = createPgPool(TEST_DB_URL);
    await db.query('SELECT 1');
    await runMigrations(db);

    app = await buildApp({
      db,
      env: { ...process.env, NODE_ENV: 'test', ADMIN_API_KEY: TEST_ADMIN_KEY },
      scryptOptions: { N: 1024, r: 8, p: 1 }
    });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    if (db) {
      if (createdSupportReportIds.length > 0) {
        await db.query(`DELETE FROM support_reports WHERE id = ANY($1::uuid[])`, [createdSupportReportIds]);
      }
      if (createdSosIds.length > 0) {
        await db.query(`DELETE FROM sos_events WHERE id = ANY($1::uuid[])`, [createdSosIds]);
      }
      if (createdReportIds.length > 0) {
        await db.query(`DELETE FROM moderation_reports WHERE id = ANY($1::uuid[])`, [createdReportIds]);
      }
      if (createdGroupIds.length > 0) {
        await db.query(`DELETE FROM group_leaders WHERE group_id = ANY($1::uuid[])`, [createdGroupIds]);
        await db.query(`DELETE FROM groups WHERE id = ANY($1::uuid[])`, [createdGroupIds]);
      }
      if (createdUserIds.length > 0) {
        await db.query(`DELETE FROM ride_telemetry_events WHERE user_id = ANY($1::uuid[])`, [createdUserIds]);
        await db.query(`DELETE FROM ephemeral_telemetry WHERE user_id = ANY($1::uuid[])`, [createdUserIds]);
        await db.query(`DELETE FROM fcm_tokens WHERE user_id = ANY($1::uuid[])`, [createdUserIds]);
        await db.query(`DELETE FROM consents WHERE user_id = ANY($1::uuid[])`, [createdUserIds]);
        await db.query(`DELETE FROM rank_progress WHERE user_id = ANY($1::uuid[])`, [createdUserIds]);
        await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdUserIds]);
      }
      await db.end();
    }
  });

  it('POST /v1/rides/:id/telemetry-summary rejects unknown eventTypes, blocks XP farming, and rolls back on failure', async () => {
    const uid = randomUUID();
    createdUserIds.push(uid);
    await db.query(
      `INSERT INTO users (id, email, display_name, country_code, account_type, status)
       VALUES ($1, $2, 'Telemetry Rider', 'MX', 'member', 'active')`,
      [uid, `tel-${uid.slice(0, 8)}@rbs.test`]
    );
    const token = issueSessionToken(uid, 'access').token;

    // 1. Unknown eventType cannot be used to farm xpEarned
    const badRes = await app.inject({
      method: 'POST',
      url: '/v1/rides/ride-abuse-1/telemetry-summary',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        events: [{ eventId: `bad-${randomUUID()}`, eventType: 'ARBITRARY_HACK', value: 100 }],
        xpEarned: 500
      }
    });
    expect(badRes.statusCode).toBe(400);
    expect(badRes.json().error).toBe('INVALID_EVENTS');

    // 2. Valid PERSONAL_KM persists and DELETE /v1/users/me purges ride_telemetry_events
    const eventId = `valid-${randomUUID()}`;
    const okRes = await app.inject({
      method: 'POST',
      url: '/v1/rides/ride-ok-1/telemetry-summary',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        events: [{ eventId, eventType: 'PERSONAL_KM', value: 12_500 }],
        xpEarned: 5
      }
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json()).toMatchObject({ accepted: 1, totalKmDelta: 12.5, xpDelta: 5 });

    const beforeDel = await db.query(`SELECT 1 FROM ride_telemetry_events WHERE user_id = $1`, [uid]);
    expect(beforeDel.rows).toHaveLength(1);

    const delRes = await app.inject({
      method: 'DELETE',
      url: '/v1/users/me',
      headers: { authorization: `Bearer ${token}` }
    });
    expect(delRes.statusCode).toBe(200);

    const afterDel = await db.query(`SELECT 1 FROM ride_telemetry_events WHERE user_id = $1`, [uid]);
    expect(afterDel.rows).toHaveLength(0);
  });

  it('POST /v1/admin/support/reports/app/:id/reply returns ISO-8601 repliedAt and validates UUID & status', async () => {
    // Unit check: real Date instance from pg is serialized as ISO-8601 (never JS Date.toString)
    const fixedDate = new Date('2026-12-05T20:15:30.000Z');
    const mockDb: DbExecutor = {
      async query() {
        return {
          rows: [
            {
              id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              status: 'resolved',
              admin_reply: 'Resuelto',
              replied_at: fixedDate
            }
          ],
          command: 'UPDATE',
          rowCount: 1,
          oid: 0,
          fields: []
        };
      },
      async end() {}
    };
    const res = await replyToAppSupportReport(
      mockDb,
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'Resuelto',
      'admin@rutabikersync.com',
      'resolved'
    );
    expect(res?.repliedAt).toBe('2026-12-05T20:15:30.000Z');

    // Integration check on real Postgres: invalid UUID -> 400, invalid status -> 400, valid -> ISO repliedAt
    const admin = await loginAdminAsCookie(app, TEST_ADMIN_KEY);
    const badId = await app.inject({
      method: 'POST',
      url: '/v1/admin/support/reports/app/not-a-uuid/reply',
      headers: admin.headers(),
      payload: { reply: 'Hola piloto' }
    });
    expect(badId.statusCode).toBe(400);
    expect(badId.json().error).toBe('INVALID_ID');

    const inserted = await db.query<{ id: string }>(
      `INSERT INTO support_reports (user_id, subject, message, status)
       VALUES (NULL, 'ISO test', 'Probando fecha ISO en respuesta', 'open')
       RETURNING id`
    );
    const reportId = inserted.rows[0].id;
    createdSupportReportIds.push(reportId);

    const badStatus = await app.inject({
      method: 'POST',
      url: `/v1/admin/support/reports/app/${reportId}/reply`,
      headers: admin.headers(),
      payload: { reply: 'Respuesta válida', status: 'bogus_status' }
    });
    expect(badStatus.statusCode).toBe(400);
    expect(badStatus.json().error).toBe('INVALID_STATUS');

    const okReply = await app.inject({
      method: 'POST',
      url: `/v1/admin/support/reports/app/${reportId}/reply`,
      headers: admin.headers(),
      payload: { reply: 'Respuesta confirmada en PG real', status: 'resolved' }
    });
    expect(okReply.statusCode).toBe(200);
    expect(okReply.json().repliedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it('OpsMetrics prevents 404 route-cardinality poisoning and truncates long 404 routes in recentErrors', async () => {
    const isolatedDb: DbExecutor = {
      async query() {
        return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] };
      },
      async end() {}
    };
    const isolatedApp = await buildApp({
      db: isolatedDb,
      env: { NODE_ENV: 'test', ADMIN_API_KEY: TEST_ADMIN_KEY }
    });
    await isolatedApp.ready();
    try {
      // Flood 220 distinct unmatched 404 paths (more than MAX_ROUTES = 200)
      for (let i = 0; i < 220; i += 1) {
        await isolatedApp.inject({ method: 'GET', url: `/v1/nonexistent-probe-${i}` });
      }
      // Also hit a very long unmatched URL
      const longPath = `/v1/${'a'.repeat(300)}`;
      await isolatedApp.inject({ method: 'GET', url: longPath });

      // Now hit a legitimate route
      await isolatedApp.inject({ method: 'GET', url: '/v1/app/version' });

      const isolatedAdmin = await loginAdminAsCookie(isolatedApp, TEST_ADMIN_KEY);
      const metricsRes = await isolatedApp.inject({
        method: 'GET',
        url: '/v1/ops/metrics',
        headers: isolatedAdmin.headers()
      });
      expect(metricsRes.statusCode).toBe(200);
      const routes = metricsRes.json().byRoute as Array<{ route: string; requests: number }>;
      // Legitimate route must be tracked under its own key (not displaced into 'other')
      expect(routes.some((r) => r.route === '/v1/app/version')).toBe(true);
      expect(routes.some((r) => r.route === '<unmatched>')).toBe(true);
      expect(routes.some((r) => r.route.startsWith('/v1/nonexistent-probe-'))).toBe(false);

      const recentRes = await isolatedApp.inject({
        method: 'GET',
        url: '/v1/ops/errors/recent?limit=5',
        headers: isolatedAdmin.headers()
      });
      expect(recentRes.statusCode).toBe(200);
      const errors = recentRes.json().errors as Array<{ route: string }>;
      const longEv = errors.find((e) => e.route.startsWith('/v1/aaaa'));
      expect(longEv).toBeDefined();
      expect(longEv!.route.length).toBeLessThanOrEqual(160);
    } finally {
      await isolatedApp.close();
    }
  });

  it('POST /v1/ops/ugc/reports/:id/resolve validates UUID and prevents concurrent double-resolution', async () => {
    const admin = await loginAdminAsCookie(app, TEST_ADMIN_KEY);
    const badId = await app.inject({
      method: 'POST',
      url: '/v1/ops/ugc/reports/not-a-uuid/resolve',
      headers: admin.headers(),
      payload: { action: 'approve' }
    });
    expect(badId.statusCode).toBe(400);
    expect(badId.json().error).toBe('INVALID_REPORT_ID');

    const u1 = randomUUID();
    const u2 = randomUUID();
    const gid = randomUUID();
    const repId = randomUUID();
    createdUserIds.push(u1, u2);
    createdGroupIds.push(gid);
    createdReportIds.push(repId);

    await db.query(
      `INSERT INTO users (id, email, display_name, country_code, account_type, status)
       VALUES ($1, $2, 'Rep1', 'MX', 'leader', 'active'),
              ($3, $4, 'Rep2', 'MX', 'member', 'active')`,
      [u1, `rep1-${u1.slice(0, 8)}@rbs.test`, u2, `rep2-${u2.slice(0, 8)}@rbs.test`]
    );
    await db.query(
      `INSERT INTO groups (id, country_code, name, name_normalized, logo_phash, principal_leader, status)
       VALUES ($1, 'MX', $2, $3, $4, $5, 'active')`,
      [gid, `Ugc Club ${gid.slice(0, 6)}`, `ugcclub${gid.slice(0, 6)}`, Buffer.alloc(8, 12), u1]
    );
    await db.query(
      `INSERT INTO moderation_reports (id, reporter, reported, group_id, reason, state)
       VALUES ($1, $2, $3, $4, 'abuse', 'open')`,
      [repId, u1, u2, gid]
    );

    const [r1, r2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/v1/ops/ugc/reports/${repId}/resolve`,
        headers: admin.headers(),
        payload: { action: 'approve', notes: 'Concurrent check 1' }
      }),
      app.inject({
        method: 'POST',
        url: `/v1/ops/ugc/reports/${repId}/resolve`,
        headers: admin.headers(),
        payload: { action: 'reject', notes: 'Concurrent check 2' }
      })
    ]);

    const codes = [r1.statusCode, r2.statusCode].sort();
    expect(codes).toEqual([200, 409]);
  });

  it('SOS bounding box scales with radiusKm > 5 km and GET /v1/sos/nearby validates coordinates', async () => {
    const deltas = computeSosBoundingBoxDeltas(10.5, 20);
    expect(deltas.latDelta).toBeGreaterThan(0.18);
    expect(deltas.lngDelta).toBeGreaterThan(0.18);

    const emitterId = randomUUID();
    const rescuerId = randomUUID();
    createdUserIds.push(emitterId, rescuerId);

    await db.query(
      `INSERT INTO users (id, email, display_name, country_code, account_type, status)
       VALUES ($1, $2, 'SOS Far Emitter', 'MX', 'member', 'active'),
              ($3, $4, 'SOS Far Rescuer', 'MX', 'member', 'active')`,
      [emitterId, `sos-e-${emitterId.slice(0, 8)}@rbs.test`, rescuerId, `sos-r-${rescuerId.slice(0, 8)}@rbs.test`]
    );
    await db.query(
      `INSERT INTO consents (id, user_id, kind, granted, policy_version)
       VALUES ($1, $2, 'emergency_package', true, '1.0'),
              ($3, $2, 'notifications', true, '1.0')`,
      [randomUUID(), rescuerId, randomUUID()]
    );
    await db.query(
      `INSERT INTO fcm_tokens (user_id, token, platform) VALUES ($1, $2, 'android')`,
      [rescuerId, `fcm-far-${rescuerId.slice(0, 8)}`]
    );
    // Rescuer at ~11.1 km north of emitter (lat + 0.10 deg) — previously dropped by hardcoded 0.05 deg box!
    await db.query(
      `INSERT INTO ephemeral_telemetry (user_id, lat, lng, heading, speed, recorded_at, created_at)
       VALUES ($1, 10.60, -66.90, 0, 0, NOW(), NOW())`,
      [rescuerId]
    );

    const emitterToken = issueSessionToken(emitterId, 'access').token;
    const rescuerToken = issueSessionToken(rescuerId, 'access').token;

    const sosRes = await app.inject({
      method: 'POST',
      url: '/v1/sos',
      headers: { authorization: `Bearer ${emitterToken}` },
      payload: { latitude: 10.50, longitude: -66.90, radiusKm: 20 }
    });
    expect(sosRes.statusCode).toBe(201);
    const sosBody = sosRes.json();
    createdSosIds.push(sosBody.sosId);
    expect(sosBody.notifiedUserIds).toContain(rescuerId);

    const nearbyRes = await app.inject({
      method: 'GET',
      url: '/v1/sos/nearby?lat=10.60&lng=-66.90&radiusKm=20',
      headers: { authorization: `Bearer ${rescuerToken}` }
    });
    expect(nearbyRes.statusCode).toBe(200);
    expect(nearbyRes.json().sosAlerts.some((a: { id: string }) => a.id === sosBody.sosId)).toBe(true);

    const invalidCoords = await app.inject({
      method: 'GET',
      url: '/v1/sos/nearby?lat=999&lng=-66.90',
      headers: { authorization: `Bearer ${rescuerToken}` }
    });
    expect(invalidCoords.statusCode).toBe(400);
    expect(invalidCoords.json().error).toBe('INVALID_COORDINATES');

    const emptyCoords = await app.inject({
      method: 'GET',
      url: '/v1/sos/nearby?lat=&lng=',
      headers: { authorization: `Bearer ${rescuerToken}` }
    });
    expect(emptyCoords.statusCode).toBe(400);
    expect(emptyCoords.json().error).toBe('INVALID_COORDINATES');
  });

  it('renderRideDetailHtml blocks javascript: social URLs and toEd25519PublicKey accepts PEM format', () => {
    const html = renderRideDetailHtml({
      slug: 'rodada-segura',
      title: 'Rodada Segura',
      description: 'Prueba XSS',
      startsAt: '2026-12-10T10:00:00.000Z',
      endsAt: null,
      status: 'planned',
      club: {
        name: 'Club Seguro',
        logoUrl: null,
        facebookUrl: 'javascript:alert(1)',
        instagramUrl: 'https://instagram.com/clubseguro',
        whatsappGroupUrl: 'data:text/html,<script>alert(1)</script>'
      },
      captain: { alias: 'Capitan' },
      meetingPointName: 'Plaza',
      destinationName: 'Playa',
      difficulty: 'media',
      maxParticipants: 30,
      requirements: null,
      estimatedDistanceKm: 45,
      estimatedDurationMin: 60,
      routeGeojson: null,
      stops: [],
      confirmedParticipants: [],
      joinPath: '/rodadas/rodada-segura/join'
    });
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('href="data:');
    expect(html).toContain('href="https://instagram.com/clubseguro"');

    const { publicKey } = generateKeyPairSync('ed25519');
    const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const parsed = toEd25519PublicKey(pem);
    expect(parsed.asymmetricKeyType).toBe('ed25519');
  });
});
