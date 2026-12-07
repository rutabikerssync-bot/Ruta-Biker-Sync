import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import type { DbExecutor } from '../src/db/pool.js';
import { loginAdminAsCookie } from './helpers/adminSession.js';

const TEST_ADMIN_KEY = 'test-zod-endpoints-admin-key-2026';
const VALID_USER_ID = '11111111-1111-4111-8111-111111111111';
const VALID_REPORT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('Zod validation — telemetry-summary & admin support reply (Ítem 3/7)', () => {
  let app: FastifyInstance;
  let lastRepliedBy: string | null = null;
  let lastStatus: string | null = null;

  beforeAll(async () => {
    const db: DbExecutor = {
      async query(sql: string, params?: unknown[]) {
        if (sql.includes('INSERT INTO ride_telemetry_events')) {
          return {
            rows: [{ event_id: String(params?.[0] ?? 'ev-1') }],
            command: 'INSERT',
            rowCount: 1,
            oid: 0,
            fields: []
          };
        }
        if (sql.includes('INSERT INTO rank_progress')) {
          return { rows: [], command: 'INSERT', rowCount: 1, oid: 0, fields: [] };
        }
        if (sql.includes('UPDATE support_reports') && sql.includes('SET admin_reply = $1')) {
          lastRepliedBy = String(params?.[1] ?? '');
          lastStatus = (params?.[2] as string | null) ?? 'in_progress';
          return {
            rows: [
              {
                id: String(params?.[3] ?? VALID_REPORT_ID),
                status: lastStatus,
                admin_reply: String(params?.[0] ?? ''),
                replied_at: '2026-12-05T21:00:00.000Z'
              }
            ],
            command: 'UPDATE',
            rowCount: 1,
            oid: 0,
            fields: []
          };
        }
        return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] };
      },
      async end() {}
    };

    app = await buildApp({ db, env: { NODE_ENV: 'test', ADMIN_API_KEY: TEST_ADMIN_KEY } });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('Handler 1: POST /v1/rides/:id/telemetry-summary', () => {
    it('A: {} (body vacío) -> 400 EMPTY_EVENTS (no VALIDATION_ERROR)', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/rides/ride-zod-1/telemetry-summary',
        headers: { 'x-user-id': VALID_USER_ID },
        payload: {}
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('EMPTY_EVENTS');
    });

    it('B: { events: [] } -> 400 EMPTY_EVENTS', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/rides/ride-zod-1/telemetry-summary',
        headers: { 'x-user-id': VALID_USER_ID },
        payload: { events: [] }
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('EMPTY_EVENTS');
    });

    it('C: events con 101 items -> 400 VALIDATION_ERROR', async () => {
      const events = Array.from({ length: 101 }, (_, idx) => ({
        eventId: `ev-${idx}`,
        eventType: 'PERSONAL_KM',
        value: 100
      }));
      const res = await app.inject({
        method: 'POST',
        url: '/v1/rides/ride-zod-1/telemetry-summary',
        headers: { 'x-user-id': VALID_USER_ID },
        payload: { events }
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('VALIDATION_ERROR');
    });

    it('D: value negativo (-5) -> 400 VALIDATION_ERROR', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/rides/ride-zod-1/telemetry-summary',
        headers: { 'x-user-id': VALID_USER_ID },
        payload: {
          events: [{ eventId: 'ev-neg', eventType: 'PERSONAL_KM', value: -5 }]
        }
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('VALIDATION_ERROR');
    });

    it('E: value > 2_000_000 (2_000_001) -> 400 VALIDATION_ERROR', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/rides/ride-zod-1/telemetry-summary',
        headers: { 'x-user-id': VALID_USER_ID },
        payload: {
          events: [{ eventId: 'ev-huge', eventType: 'PERSONAL_KM', value: 2_000_001 }]
        }
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('VALIDATION_ERROR');
    });

    it('F: eventType ARBITRARY_HACK -> 400 INVALID_EVENTS (conserva contrato de #10)', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/rides/ride-zod-1/telemetry-summary',
        headers: { 'x-user-id': VALID_USER_ID },
        payload: {
          events: [{ eventId: 'ev-hack', eventType: 'ARBITRARY_HACK', value: 100 }],
          xpEarned: 500
        }
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('INVALID_EVENTS');
    });

    it('G: xpEarned > 500 (501) -> 400 VALIDATION_ERROR', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/rides/ride-zod-1/telemetry-summary',
        headers: { 'x-user-id': VALID_USER_ID },
        payload: {
          events: [{ eventId: 'ev-xp', eventType: 'PERSONAL_KM', value: 1000 }],
          xpEarned: 501
        }
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('VALIDATION_ERROR');
    });

    it('L1: body no-objeto ("string") -> 400 VALIDATION_ERROR', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/rides/ride-zod-1/telemetry-summary',
        headers: {
          'x-user-id': VALID_USER_ID,
          'content-type': 'application/json'
        },
        payload: '"string"'
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('VALIDATION_ERROR');
    });

    it('Extra: permite campos extra sin .strict() en payload válido -> 200', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/rides/ride-zod-1/telemetry-summary',
        headers: { 'x-user-id': VALID_USER_ID },
        payload: {
          rideId: 'ride-zod-1',
          events: [{ eventId: 'ev-extra', eventType: 'PERSONAL_KM', value: 2500, extraNested: true }],
          xpEarned: 10,
          futureClientField: 'v2'
        }
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ ok: true, accepted: 1, totalKmDelta: 2.5 });
    });
  });

  describe('Handler 2: POST /v1/admin/support/reports/app/:id/reply', () => {
    it('H: status: "" -> 200 (se trata como undefined, no "") y status: "open" -> 200 con "open"', async () => {
      const admin = await loginAdminAsCookie(app, TEST_ADMIN_KEY);
      const resEmpty = await app.inject({
        method: 'POST',
        url: `/v1/admin/support/reports/app/${VALID_REPORT_ID}/reply`,
        headers: admin.headers(),
        payload: { reply: 'Respuesta válida con status vacío', status: '' }
      });
      expect(resEmpty.statusCode).toBe(200);
      expect(resEmpty.json()).toMatchObject({ success: true, reportId: VALID_REPORT_ID, status: 'in_progress' });

      const resOpen = await app.inject({
        method: 'POST',
        url: `/v1/admin/support/reports/app/${VALID_REPORT_ID}/reply`,
        headers: admin.headers(),
        payload: { reply: 'Respuesta válida con status open', status: 'open' }
      });
      expect(resOpen.statusCode).toBe(200);
      expect(resOpen.json()).toMatchObject({ success: true, reportId: VALID_REPORT_ID, status: 'open' });
    });

    it('I: adminEmail de 200 chars -> 200 con truncamiento a 160 chars (Opción A)', async () => {
      const admin = await loginAdminAsCookie(app, TEST_ADMIN_KEY);
      const longEmail = 'a'.repeat(200);
      const res = await app.inject({
        method: 'POST',
        url: `/v1/admin/support/reports/app/${VALID_REPORT_ID}/reply`,
        headers: admin.headers(),
        payload: { reply: 'Respuesta válida con email largo', adminEmail: longEmail }
      });
      expect(res.statusCode).toBe(200);
      expect(lastRepliedBy).toHaveLength(160);
    });

    it('M: adminEmail no-string (123) -> 400 VALIDATION_ERROR', async () => {
      const admin = await loginAdminAsCookie(app, TEST_ADMIN_KEY);
      const res = await app.inject({
        method: 'POST',
        url: `/v1/admin/support/reports/app/${VALID_REPORT_ID}/reply`,
        headers: admin.headers(),
        payload: { reply: 'Respuesta válida con email numérico', adminEmail: 123 }
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('VALIDATION_ERROR');
    });

    it('J: reply de 1 char ("a") -> 400 INVALID_REPLY', async () => {
      const admin = await loginAdminAsCookie(app, TEST_ADMIN_KEY);
      const res = await app.inject({
        method: 'POST',
        url: `/v1/admin/support/reports/app/${VALID_REPORT_ID}/reply`,
        headers: admin.headers(),
        payload: { reply: 'a' }
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('INVALID_REPLY');
    });

    it('K: status: "bogus" -> 400 INVALID_STATUS (conserva contrato de #10)', async () => {
      const admin = await loginAdminAsCookie(app, TEST_ADMIN_KEY);
      const res = await app.inject({
        method: 'POST',
        url: `/v1/admin/support/reports/app/${VALID_REPORT_ID}/reply`,
        headers: admin.headers(),
        payload: { reply: 'Respuesta válida', status: 'bogus' }
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('INVALID_STATUS');
    });

    it('L2: body no-objeto ("string") -> 400 VALIDATION_ERROR', async () => {
      const admin = await loginAdminAsCookie(app, TEST_ADMIN_KEY);
      const res = await app.inject({
        method: 'POST',
        url: `/v1/admin/support/reports/app/${VALID_REPORT_ID}/reply`,
        headers: admin.headers({
          'content-type': 'application/json'
        }),
        payload: '"string"'
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('VALIDATION_ERROR');
    });

    it('UUID: id no-UUID -> 400 INVALID_ID (conserva isValidUuid de #10)', async () => {
      const admin = await loginAdminAsCookie(app, TEST_ADMIN_KEY);
      const res = await app.inject({
        method: 'POST',
        url: '/v1/admin/support/reports/app/not-a-uuid/reply',
        headers: admin.headers(),
        payload: { reply: 'Hola piloto' }
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('INVALID_ID');
    });
  });
});
