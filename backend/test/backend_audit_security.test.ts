import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createPgPool, runMigrations, type DbExecutor } from '../src/db/pool.js';
import {
  getSessionKeyring,
  hashRefreshToken,
  issueSessionToken,
  setSessionKeyring,
  type SessionKeyring
} from '../src/lib/auth.js';

const TEST_DB_URL =
  process.env.PG_TEST_URL ?? 'postgresql://rbs:rbs_dev_password@127.0.0.1:5433/rbs_test';
const TEST_ADMIN_KEY = 'audit-security-admin-key-2026';
const TEST_RTDN_SECRET = 'rtdn-prod-webhook-secret-2026-strong';
const PROD_KEYRING_JSON = JSON.stringify({
  k1: 'audit-prod-hmac-signing-key-at-least-32-bytes-001'
});

describe('Backend Audit — Security Hardening Followups', () => {
  let db: DbExecutor;
  let app: FastifyInstance;
  let prodAppNoRtdnSecret: FastifyInstance;
  let prodAppWithRtdnSecret: FastifyInstance;
  let savedKeyring: SessionKeyring;

  const createdUserIds: string[] = [];
  const createdPlayMsgIds: string[] = [];

  beforeAll(async () => {
    db = createPgPool(TEST_DB_URL);
    await db.query('SELECT 1');
    await runMigrations(db);
    savedKeyring = getSessionKeyring();

    app = await buildApp({
      db,
      env: { ...process.env, NODE_ENV: 'test', ADMIN_API_KEY: TEST_ADMIN_KEY },
      scryptOptions: { N: 1024, r: 8, p: 1 }
    });
    await app.ready();

    prodAppNoRtdnSecret = await buildApp({
      db,
      env: {
        NODE_ENV: 'production',
        AUTH_TOKEN_KEYS_JSON: PROD_KEYRING_JSON,
        AUTH_TOKEN_ACTIVE_KID: 'k1',
        ADMIN_API_KEY: TEST_ADMIN_KEY
      }
    });
    await prodAppNoRtdnSecret.ready();

    prodAppWithRtdnSecret = await buildApp({
      db,
      env: {
        NODE_ENV: 'production',
        AUTH_TOKEN_KEYS_JSON: PROD_KEYRING_JSON,
        AUTH_TOKEN_ACTIVE_KID: 'k1',
        ADMIN_API_KEY: TEST_ADMIN_KEY,
        PLAY_RTDN_WEBHOOK_SECRET: TEST_RTDN_SECRET
      }
    });
    await prodAppWithRtdnSecret.ready();
  });

  afterAll(async () => {
    setSessionKeyring(savedKeyring);
    await app?.close();
    await prodAppNoRtdnSecret?.close();
    await prodAppWithRtdnSecret?.close();
    if (db) {
      if (createdPlayMsgIds.length > 0) {
        await db.query(`DELETE FROM play_events WHERE message_id = ANY($1::text[])`, [createdPlayMsgIds]);
      }
      if (createdUserIds.length > 0) {
        await db.query(`DELETE FROM refresh_tokens WHERE user_id = ANY($1::uuid[])`, [createdUserIds]);
        await db.query(`DELETE FROM rank_progress WHERE user_id = ANY($1::uuid[])`, [createdUserIds]);
        await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdUserIds]);
      }
      await db.end();
    }
  });

  it('POST /v1/auth/refresh blocks suspended users and revokes their refresh tokens', async () => {
    const uid = randomUUID();
    createdUserIds.push(uid);
    await db.query(
      `INSERT INTO users (id, email, display_name, country_code, account_type, status)
       VALUES ($1, $2, 'Suspended Refresher', 'MX', 'member', 'suspended')`,
      [uid, `susp-ref-${uid.slice(0, 8)}@rbs.test`]
    );

    const refresh = issueSessionToken(uid, 'refresh');
    await db.query(
      `INSERT INTO refresh_tokens (token_hash, user_id, expires_at) VALUES ($1, $2, $3)`,
      [refresh.tokenHash, uid, refresh.expiresAtIso]
    );

    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      payload: { refreshToken: refresh.token }
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('ACCOUNT_INACTIVE');

    const stored = await db.query<{ revoked_at: Date | null }>(
      `SELECT revoked_at FROM refresh_tokens WHERE token_hash = $1`,
      [hashRefreshToken(refresh.token)]
    );
    expect(stored.rows[0]?.revoked_at).not.toBeNull();
  });

  it('POST /v1/auth/refresh prevents concurrent TOCTOU double-rotation on the same refresh token', async () => {
    const uid = randomUUID();
    createdUserIds.push(uid);
    await db.query(
      `INSERT INTO users (id, email, display_name, country_code, account_type, status)
       VALUES ($1, $2, 'Concurrent Rider', 'MX', 'member', 'active')`,
      [uid, `conc-ref-${uid.slice(0, 8)}@rbs.test`]
    );

    const refresh = issueSessionToken(uid, 'refresh');
    await db.query(
      `INSERT INTO refresh_tokens (token_hash, user_id, expires_at) VALUES ($1, $2, $3)`,
      [refresh.tokenHash, uid, refresh.expiresAtIso]
    );

    const [r1, r2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/v1/auth/refresh',
        payload: { refreshToken: refresh.token }
      }),
      app.inject({
        method: 'POST',
        url: '/v1/auth/refresh',
        payload: { refreshToken: refresh.token }
      })
    ]);

    const codes = [r1.statusCode, r2.statusCode].sort();
    expect(codes).toEqual([200, 401]);
    const failed = r1.statusCode === 401 ? r1 : r2;
    expect(failed.json().error).toBe('REFRESH_TOKEN_REUSED');
  });

  it('POST /v1/play/rtdn fails closed in production without secret, enforces constant-time secret, and deduplicates atomically', async () => {
    const msgId = `rtdn-sec-${randomUUID()}`;
    createdPlayMsgIds.push(msgId);
    const payload = {
      messageId: msgId,
      purchaseToken: 'non-existent-token-123456',
      productId: 'leader_monthly',
      notificationType: 'SUBSCRIPTION_RENEWED'
    };

    const unconfigured = await prodAppNoRtdnSecret.inject({
      method: 'POST',
      url: '/v1/play/rtdn',
      payload
    });
    expect(unconfigured.statusCode).toBe(503);
    expect(unconfigured.json().error).toBe('RTDN_WEBHOOK_NOT_CONFIGURED');

    const missingSecret = await prodAppWithRtdnSecret.inject({
      method: 'POST',
      url: '/v1/play/rtdn',
      payload
    });
    expect(missingSecret.statusCode).toBe(401);
    expect(missingSecret.json().error).toBe('UNAUTHORIZED_RTDN_WEBHOOK');

    const wrongSecret = await prodAppWithRtdnSecret.inject({
      method: 'POST',
      url: '/v1/play/rtdn',
      headers: { 'x-rtdn-secret': 'wrong-secret' },
      payload
    });
    expect(wrongSecret.statusCode).toBe(401);

    const [first, second] = await Promise.all([
      prodAppWithRtdnSecret.inject({
        method: 'POST',
        url: '/v1/play/rtdn',
        headers: { 'x-rtdn-secret': TEST_RTDN_SECRET },
        payload
      }),
      prodAppWithRtdnSecret.inject({
        method: 'POST',
        url: '/v1/play/rtdn',
        headers: { authorization: `Bearer ${TEST_RTDN_SECRET}` },
        payload
      })
    ]);

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    const statuses = [first.json().status, second.json().status].sort();
    expect(statuses).toEqual(['duplicate_ignored', 'unknown_purchase_token_recorded']);

    // Pub/Sub OIDC Bearer JWT + ?token=<secret> must succeed (not short-circuit on Bearer)
    const pubSubWithQueryToken = await prodAppWithRtdnSecret.inject({
      method: 'POST',
      url: `/v1/play/rtdn?token=${encodeURIComponent(TEST_RTDN_SECRET)}`,
      headers: { authorization: 'Bearer eyJhbGciOiJSUzI1NiJ9.fake-oidc.sig' },
      payload: { ...payload, messageId: `rtdn-pubsub-${randomUUID()}` }
    });
    expect(pubSubWithQueryToken.statusCode).toBe(200);
  });

  it('Admin session enforces Secure flag in production, safely handles multi-byte UTF-8 CSRF tokens, and blocks cross-site logout', async () => {
    const loginRes = await prodAppWithRtdnSecret.inject({
      method: 'POST',
      url: '/v1/admin/session',
      remoteAddress: '198.51.100.240',
      payload: { apiKey: TEST_ADMIN_KEY }
    });
    expect(loginRes.statusCode).toBe(200);
    const setCookie = String(loginRes.headers['set-cookie']);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');
    expect(setCookie).toContain('Secure');

    const { csrfToken } = loginRes.json() as { csrfToken: string };
    const cookiePair = setCookie.split(';')[0];

    // Multi-byte UTF-8 string with the SAME JS .length as csrfToken must return 403 (never 500 RangeError)
    const multiByteCsrf = 'é'.repeat(csrfToken.length);
    expect(multiByteCsrf.length).toBe(csrfToken.length);
    const badCsrfRes = await prodAppWithRtdnSecret.inject({
      method: 'POST',
      url: '/v1/ops/ugc/block',
      remoteAddress: '198.51.100.240',
      headers: { cookie: cookiePair, 'x-csrf-token': multiByteCsrf },
      payload: { userId: randomUUID(), reason: 'Multi-byte UTF-8 CSRF check' }
    });
    expect(badCsrfRes.statusCode).toBe(403);
    expect(badCsrfRes.json().error).toBe('INVALID_CSRF_TOKEN');

    // Cross-site DELETE /v1/admin/session is rejected
    const crossSiteLogout = await prodAppWithRtdnSecret.inject({
      method: 'DELETE',
      url: '/v1/admin/session',
      remoteAddress: '198.51.100.240',
      headers: { cookie: cookiePair, 'sec-fetch-site': 'cross-site' }
    });
    expect(crossSiteLogout.statusCode).toBe(403);
    expect(crossSiteLogout.json().error).toBe('CROSS_SITE_LOGOUT_FORBIDDEN');

    // Missing CSRF without Sec-Fetch-Site: same-origin on DELETE /v1/admin/session is rejected
    const missingCsrfLogout = await prodAppWithRtdnSecret.inject({
      method: 'DELETE',
      url: '/v1/admin/session',
      remoteAddress: '198.51.100.240',
      headers: { cookie: cookiePair }
    });
    expect(missingCsrfLogout.statusCode).toBe(403);
    expect(missingCsrfLogout.json().error).toBe('INVALID_CSRF_TOKEN');

    // Invalid CSRF header on logout is rejected
    const badCsrfLogout = await prodAppWithRtdnSecret.inject({
      method: 'DELETE',
      url: '/v1/admin/session',
      remoteAddress: '198.51.100.240',
      headers: { cookie: cookiePair, 'x-csrf-token': multiByteCsrf }
    });
    expect(badCsrfLogout.statusCode).toBe(403);

    // Valid logout clears cookie with Secure flag
    const okLogout = await prodAppWithRtdnSecret.inject({
      method: 'DELETE',
      url: '/v1/admin/session',
      remoteAddress: '198.51.100.240',
      headers: { cookie: cookiePair, 'x-csrf-token': csrfToken }
    });
    expect(okLogout.statusCode).toBe(200);
    expect(String(okLogout.headers['set-cookie'])).toContain('Max-Age=0');
    expect(String(okLogout.headers['set-cookie'])).toContain('Secure');
  });

  it('Global error handler sanitizes internal DB errors and maps PG 22P02 to 400', async () => {
    const brokenDb: DbExecutor = {
      async query(sql: string) {
        if (sql.includes('FROM support_reports')) {
          throw new Error('relation "secret_internal_table" violates constraint "pg_internal_xyz"');
        }
        const pgErr = Object.assign(new Error('invalid input syntax for type uuid: "bad"'), {
          code: '22P02'
        });
        throw pgErr;
      },
      async end() {}
    };

    const isolatedApp = await buildApp({
      db: brokenDb,
      env: { NODE_ENV: 'test', ADMIN_API_KEY: TEST_ADMIN_KEY }
    });
    await isolatedApp.ready();
    try {
      const uid = randomUUID();
      const token = issueSessionToken(uid, 'access').token;

      const err500 = await isolatedApp.inject({
        method: 'GET',
        url: '/v1/support/reports',
        headers: { authorization: `Bearer ${token}` }
      });
      expect(err500.statusCode).toBe(500);
      expect(err500.json()).toEqual({
        error: 'INTERNAL_SERVER_ERROR',
        message: 'Error interno del servidor'
      });
      expect(err500.body).not.toContain('secret_internal_table');

      const err22P02 = await isolatedApp.inject({
        method: 'GET',
        url: '/v1/users/me/consents',
        headers: { authorization: `Bearer ${token}` }
      });
      expect(err22P02.statusCode).toBe(400);
      expect(err22P02.json().error).toBe('INVALID_IDENTIFIER');
    } finally {
      await isolatedApp.close();
    }
  });
});
