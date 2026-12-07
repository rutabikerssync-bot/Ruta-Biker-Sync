import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createPgPool, runMigrations, type DbExecutor } from '../src/db/pool.js';
import { loginAdminAsCookie } from './helpers/adminSession.js';
import {
  LoginAttemptTracker,
  getSessionKeyring,
  issueSessionToken,
  setSessionKeyring,
  verifySessionToken,
  type SessionKeyring
} from '../src/lib/auth.js';
import { AdminAuthLockoutTracker } from '../src/lib/adminAuth.js';
import { CredentialKeyring } from '../src/lib/credentials.js';

const TEST_DB_URL =
  process.env.PG_TEST_URL ?? 'postgresql://rbs:rbs_dev_password@127.0.0.1:5433/rbs_test';
const TEST_ADMIN_KEY = 'super-secret-admin-key-2026-prb';
const PROD_KEYRING_JSON = JSON.stringify({
  k1: 'prod-hmac-signing-key-at-least-32-bytes-long-001'
});

const VALID_WEBP = Buffer.from(
  '52494646240000005745425056503820180000003001009d012a0100010002003425a400037000fe',
  'hex'
);

describe('PR B — Endurecimiento de Seguridad y Rutas Críticas', () => {
  let db: DbExecutor;
  let app: FastifyInstance;
  let prodApp: FastifyInstance;
  let savedKeyring: SessionKeyring;

  let leaderId = '';
  let leaderToken = '';
  let coLeaderId = '';
  let outsiderId = '';
  let outsiderToken = '';
  let suspendedUserId = '';
  let groupId = '';
  let rideId = '';
  let sosId = '';

  beforeAll(async () => {
    db = createPgPool(TEST_DB_URL);
    await db.query('SELECT 1');
    await runMigrations(db);

    const suffix = randomUUID().slice(0, 8);
    leaderId = randomUUID();
    coLeaderId = randomUUID();
    outsiderId = randomUUID();
    suspendedUserId = randomUUID();
    groupId = randomUUID();
    rideId = randomUUID();
    sosId = randomUUID();

    await db.query(
      `INSERT INTO users (id, email, display_name, country_code, account_type, status)
       VALUES ($1, $2, 'Sec Leader', 'MX', 'leader', 'active'),
              ($3, $4, 'Sec CoLeader', 'MX', 'leader', 'active'),
              ($5, $6, 'Sec Outsider', 'MX', 'member', 'active'),
              ($7, $8, 'Sec Suspended', 'MX', 'member', 'suspended')`,
      [
        leaderId,
        `sec-leader-${suffix}@rbs.test`,
        coLeaderId,
        `sec-coleader-${suffix}@rbs.test`,
        outsiderId,
        `sec-outsider-${suffix}@rbs.test`,
        suspendedUserId,
        `sec-suspended-${suffix}@rbs.test`
      ]
    );
    await db.query(
      `INSERT INTO rank_progress (user_id, valid_rides) VALUES ($1, 0), ($2, 0), ($3, 0), ($4, 0)`,
      [leaderId, coLeaderId, outsiderId, suspendedUserId]
    );
    await db.query(
      `INSERT INTO groups (id, country_code, name, name_normalized, logo_phash, principal_leader, status)
       VALUES ($1, 'MX', $2, $3, $4, $5, 'active')`,
      [groupId, `Sec Club ${suffix}`, `secclub${suffix}`, Buffer.alloc(8, 3), leaderId]
    );
    await db.query(
      `INSERT INTO group_leaders (group_id, user_id, is_principal, club_role)
       VALUES ($1, $2, true, 'Presidente'), ($1, $3, false, 'Vicepresidente')`,
      [groupId, leaderId, coLeaderId]
    );
    await db.query(
      `INSERT INTO rides (id, host_group, host_leader, title, state, starts_at)
       VALUES ($1, $2, $3, 'Rodada Segura', 'planned', now() + interval '2 days')`,
      [rideId, groupId, leaderId]
    );
    await db.query(
      `INSERT INTO sos_events (id, user_id, latitude, longitude, status, created_at)
       VALUES ($1, $2, 10.50, -66.91, 'active', now())`,
      [sosId, leaderId]
    );

    savedKeyring = getSessionKeyring();

    app = await buildApp({
      db,
      env: { ...process.env, NODE_ENV: 'test', ADMIN_API_KEY: TEST_ADMIN_KEY },
      rateLimitAuthMaxPerHour: 100,
      rateLimitSupportReportMaxPerHour: 3,
      scryptOptions: { N: 1024, r: 8, p: 1 }
    });
    await app.ready();

    prodApp = await buildApp({
      db,
      env: {
        NODE_ENV: 'production',
        AUTH_TOKEN_KEYS_JSON: PROD_KEYRING_JSON,
        AUTH_TOKEN_ACTIVE_KID: 'k1',
        ADMIN_API_KEY: TEST_ADMIN_KEY
      },
      rateLimitAuthMaxPerHour: 100
    });
    await prodApp.ready();

    // Emitir tokens con el keyring activo tras construir prodApp
    leaderToken = issueSessionToken(leaderId, 'access').token;
    outsiderToken = issueSessionToken(outsiderId, 'access').token;
  });

  afterAll(async () => {
    setSessionKeyring(savedKeyring);
    await app?.close();
    await prodApp?.close();
    if (db) {
      await db.query(`DELETE FROM sos_events WHERE id = $1`, [sosId]);
      await db.query(`DELETE FROM ride_guest_invitations WHERE ride_id = $1`, [rideId]);
      await db.query(`DELETE FROM rides WHERE id = $1`, [rideId]);
      await db.query(`DELETE FROM group_certifications WHERE group_id = $1`, [groupId]);
      await db.query(`DELETE FROM group_leaders WHERE group_id = $1`, [groupId]);
      await db.query(`DELETE FROM groups WHERE id = $1`, [groupId]);
      await db.query(`DELETE FROM rank_progress WHERE user_id = ANY($1::uuid[])`, [
        [leaderId, coLeaderId, outsiderId, suspendedUserId]
      ]);
      await db.query(`DELETE FROM consents WHERE user_id = ANY($1::uuid[])`, [
        [leaderId, coLeaderId, outsiderId, suspendedUserId]
      ]);
      await db.query(`DELETE FROM refresh_tokens WHERE user_id = ANY($1::uuid[])`, [
        [leaderId, coLeaderId, outsiderId, suspendedUserId]
      ]);
      await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [
        [leaderId, coLeaderId, outsiderId, suspendedUserId]
      ]);
      await db.end();
    }
  });

  it('producción rechaza x-user-id en /v1/users/me y en rideLifecycleRoutes, pero acepta Bearer válido', async () => {
    const rawHeaderMe = await prodApp.inject({
      method: 'GET',
      url: '/v1/users/me',
      headers: { 'x-user-id': leaderId }
    });
    expect(rawHeaderMe.statusCode).toBe(401);

    const rawHeaderRoster = await prodApp.inject({
      method: 'GET',
      url: `/v1/routes/${randomUUID()}/roster`,
      headers: { 'x-user-id': leaderId }
    });
    expect(rawHeaderRoster.statusCode).toBe(401);

    // Token firmado con el keyring activo de producción
    const prodToken = issueSessionToken(leaderId, 'access').token;
    const withBearer = await prodApp.inject({
      method: 'GET',
      url: '/v1/users/me',
      headers: { authorization: `Bearer ${prodToken}` }
    });
    expect(withBearer.statusCode).toBe(200);
    expect(withBearer.json().id).toBe(leaderId);
  });

  it('producción desactiva activateLeaderDemo, rechaza registro/login sin password y bloquea cuentas suspendidas', async () => {
    const suffix = randomUUID().slice(0, 8);
    // 1. Registro sin password rechazado en producción
    const noPwd = await prodApp.inject({
      method: 'POST',
      url: '/v1/auth/register',
      remoteAddress: '198.51.100.201',
      payload: {
        email: `nopwd-${suffix}@rbs.test`,
        displayName: 'No Password',
        countryCode: 'MX',
        acceptedTermsAndConvivencia: true
      }
    });
    expect(noPwd.statusCode).toBe(400);
    expect(noPwd.json().error).toBe('PASSWORD_REQUIRED');

    // 2. activateLeaderDemo ignorado en producción (queda como 'member')
    const demoAttempt = await prodApp.inject({
      method: 'POST',
      url: '/v1/auth/register',
      remoteAddress: '198.51.100.202',
      payload: {
        email: `prod-demo-${suffix}@rbs.test`,
        password: 'StrongPassword2026!',
        displayName: 'Prod Demo',
        countryCode: 'MX',
        acceptedTermsAndConvivencia: true,
        activateLeaderDemo: true
      }
    });
    expect(demoAttempt.statusCode).toBe(200);
    expect(demoAttempt.json().user.accountType).toBe('member');
    const createdId = demoAttempt.json().user.id as string;

    // 3. Cuenta suspendida rechazada con 403 ACCOUNT_INACTIVE
    const suspendedEmail = (
      await db.query<{ email: string }>(`SELECT email FROM users WHERE id = $1`, [suspendedUserId])
    ).rows[0].email;
    const suspendedRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      remoteAddress: '198.51.100.203',
      payload: {
        email: suspendedEmail,
        countryCode: 'MX',
        acceptedTermsAndConvivencia: true
      }
    });
    expect(suspendedRes.statusCode).toBe(403);
    expect(suspendedRes.json().error).toBe('ACCOUNT_INACTIVE');

    // 4. Cuenta existente sin password_hash rechazada en producción
    const leaderEmail = (
      await db.query<{ email: string }>(`SELECT email FROM users WHERE id = $1`, [leaderId])
    ).rows[0].email;
    const pwdlessProd = await prodApp.inject({
      method: 'POST',
      url: '/v1/auth/login',
      remoteAddress: '198.51.100.204',
      payload: {
        email: leaderEmail,
        countryCode: 'MX',
        acceptedTermsAndConvivencia: true
      }
    });
    expect(pwdlessProd.statusCode).toBe(401);
    expect(pwdlessProd.json().error).toBe('GOOGLE_SIGNIN_REQUIRED');

    // Limpieza usuario temporal
    await db.query(`DELETE FROM refresh_tokens WHERE user_id = $1`, [createdId]);
    await db.query(`DELETE FROM consents WHERE user_id = $1`, [createdId]);
    await db.query(`DELETE FROM rank_progress WHERE user_id = $1`, [createdId]);
    await db.query(`DELETE FROM users WHERE id = $1`, [createdId]);
  });

  it('POST /v1/groups/:id/certifications exige requireAdminAuth y valida UUID/tipo', async () => {
    const unauth = await app.inject({
      method: 'POST',
      url: `/v1/groups/${groupId}/certifications`,
      remoteAddress: '198.51.100.110',
      payload: { certification_type: 'platform_support' }
    });
    expect(unauth.statusCode).toBe(401);

    const admin = await loginAdminAsCookie(app, TEST_ADMIN_KEY);
    const badUuid = await app.inject({
      method: 'POST',
      url: `/v1/groups/not-a-uuid/certifications`,
      headers: admin.headers(),
      payload: { certification_type: 'platform_support' }
    });
    expect(badUuid.statusCode).toBe(400);

    const badType = await app.inject({
      method: 'POST',
      url: `/v1/groups/${groupId}/certifications`,
      headers: admin.headers(),
      payload: { certification_type: 'fake_type' }
    });
    expect(badType.statusCode).toBe(400);

    const ok = await app.inject({
      method: 'POST',
      url: `/v1/groups/${groupId}/certifications`,
      headers: admin.headers(),
      payload: { certification_type: 'platform_support' }
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().certification_type).toBe('platform_support');
  });

  it('POST /v1/rides/:rideId/guest-invitations verifica liderazgo de la rodada y valida UUIDs', async () => {
    const badRide = await app.inject({
      method: 'POST',
      url: '/v1/rides/bad-id/guest-invitations',
      headers: { authorization: `Bearer ${leaderToken}` },
      payload: { userId: outsiderId }
    });
    expect(badRide.statusCode).toBe(400);

    const missingRide = await app.inject({
      method: 'POST',
      url: `/v1/rides/${randomUUID()}/guest-invitations`,
      headers: { authorization: `Bearer ${leaderToken}` },
      payload: { userId: outsiderId }
    });
    expect(missingRide.statusCode).toBe(404);

    const forbidden = await app.inject({
      method: 'POST',
      url: `/v1/rides/${rideId}/guest-invitations`,
      headers: { authorization: `Bearer ${outsiderToken}` },
      payload: { userId: outsiderId }
    });
    expect(forbidden.statusCode).toBe(403);

    const ok = await app.inject({
      method: 'POST',
      url: `/v1/rides/${rideId}/guest-invitations`,
      headers: { authorization: `Bearer ${leaderToken}` },
      payload: { userId: outsiderId, expiresInHours: 24 }
    });
    expect(ok.statusCode).toBe(201);
  });

  it('GET /v1/sos/:id y POST /v1/sos/:id/resolve exigen autorización y validan UUID', async () => {
    const badGet = await app.inject({
      method: 'GET',
      url: '/v1/sos/not-a-uuid',
      headers: { authorization: `Bearer ${leaderToken}` }
    });
    expect(badGet.statusCode).toBe(400);

    // Outsider sin consentimiento emergency_package ni club compartido recibe 403
    const forbiddenGet = await app.inject({
      method: 'GET',
      url: `/v1/sos/${sosId}`,
      headers: { authorization: `Bearer ${outsiderToken}` }
    });
    expect(forbiddenGet.statusCode).toBe(403);

    // Outsider no puede resolver SOS ajeno -> 403
    const forbiddenResolve = await app.inject({
      method: 'POST',
      url: `/v1/sos/${sosId}/resolve`,
      headers: { authorization: `Bearer ${outsiderToken}` }
    });
    expect(forbiddenResolve.statusCode).toBe(403);

    // Co-líder del club del emisor sí puede ver y resolver el SOS
    const coLeaderToken = issueSessionToken(coLeaderId, 'access').token;
    const allowedGet = await app.inject({
      method: 'GET',
      url: `/v1/sos/${sosId}`,
      headers: { authorization: `Bearer ${coLeaderToken}` }
    });
    expect(allowedGet.statusCode).toBe(200);

    const allowedResolve = await app.inject({
      method: 'POST',
      url: `/v1/sos/${sosId}/resolve`,
      headers: { authorization: `Bearer ${coLeaderToken}` }
    });
    expect(allowedResolve.statusCode).toBe(200);
    expect(allowedResolve.json().status).toBe('resolved');

    // Resolver de nuevo -> 404
    const secondResolve = await app.inject({
      method: 'POST',
      url: `/v1/sos/${sosId}/resolve`,
      headers: { authorization: `Bearer ${coLeaderToken}` }
    });
    expect(secondResolve.statusCode).toBe(404);
  });

  it('DELETE /v1/groups/:id/leaders/:leaderUid rechaza outsiders con 403 y valida UUID', async () => {
    const badUuid = await app.inject({
      method: 'DELETE',
      url: '/v1/groups/invalid/leaders/invalid',
      headers: { authorization: `Bearer ${leaderToken}` }
    });
    expect(badUuid.statusCode).toBe(400);

    const outsiderAttempt = await app.inject({
      method: 'DELETE',
      url: `/v1/groups/${groupId}/leaders/${coLeaderId}`,
      headers: { authorization: `Bearer ${outsiderToken}` }
    });
    expect(outsiderAttempt.statusCode).toBe(403);
    expect(outsiderAttempt.json().error).toBe('LEADER_REQUIRED');

    const noVoteAttempt = await app.inject({
      method: 'DELETE',
      url: `/v1/groups/${groupId}/leaders/${coLeaderId}`,
      headers: { authorization: `Bearer ${leaderToken}` }
    });
    expect(noVoteAttempt.statusCode).toBe(409);
    expect(noVoteAttempt.json().error).toBe('MAJORITY_VOTE_REQUIRED');
  });

  it('POST /v1/maps/custom-route bloquea path traversal y sanitiza descargas', async () => {
    for (const maliciousId of ['../../etc/passwd', '../escape', 'A_UPPER', 'a/b', 'x']) {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/maps/custom-route',
        headers: { authorization: `Bearer ${leaderToken}` },
        payload: {
          id: maliciousId,
          name: 'Ruta Maliciosa',
          boundingBox: [10.4, -67.0, 10.6, -66.8]
        }
      });
      expect(res.statusCode, maliciousId).toBe(400);
      expect(res.json().error).toBe('INVALID_REGION_ID');
    }

    const validId = `sec-route-${randomUUID().slice(0, 6)}`;
    const created = await app.inject({
      method: 'POST',
      url: '/v1/maps/custom-route',
      headers: { authorization: `Bearer ${leaderToken}` },
      payload: {
        id: validId,
        name: 'Ruta Segura',
        boundingBox: [10.4, -67.0, 10.6, -66.8]
      }
    });
    expect(created.statusCode).toBe(201);
    const dl = await app.inject({
      method: 'GET',
      url: `/v1/maps/regions/${validId}/download`,
      headers: { authorization: `Bearer ${leaderToken}` }
    });
    expect(dl.statusCode).toBe(200);
    expect(dl.headers['content-disposition']).toBe(`attachment; filename="${validId}.pmtiles"`);
  });

  it('CredentialKeyring carga CREDENTIAL_SIGNING_PRIVATE_KEY (PEM y DER) de forma determinista', () => {
    const pair = generateKeyPairSync('ed25519');
    const pem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const derBase64 = Buffer.from(pair.privateKey.export({ type: 'pkcs8', format: 'der' })).toString('base64');

    const kr1 = new CredentialKeyring('fixed-k1', { privateKey: pem });
    const kr2 = new CredentialKeyring('fixed-k1', { privateKey: derBase64 });
    expect(kr1.getPublicKeyMap()['fixed-k1']).toBe(kr2.getPublicKeyMap()['fixed-k1']);
  });

  it('verifySessionToken bloquea prototype lookup en kid (toString / constructor / __proto__)', () => {
    const kr: SessionKeyring = { activeKid: 'k1', keys: { k1: 'a-very-strong-secret-key-32-bytes!' } };
    for (const badKid of ['toString', 'constructor', '__proto__', 'valueOf']) {
      const fakePayload = Buffer.from(
        JSON.stringify({
          alg: 'HS256',
          kid: badKid,
          sub: leaderId,
          jti: randomUUID(),
          iat: Math.floor(Date.now() / 1000),
          exp: Math.floor(Date.now() / 1000) + 600,
          kind: 'access'
        })
      ).toString('base64url');
      expect(verifySessionToken(`${fakePayload}.fakesig`, undefined, 'access', kr)).toBeNull();
    }
  });

  it('LoginAttemptTracker y AdminAuthLockoutTracker acotan memoria ante inundación', () => {
    const loginTracker = new LoginAttemptTracker(120);
    for (let i = 0; i < 300; i += 1) {
      loginTracker.recordFailure(`flood${i}@rbs.test`, `10.0.0.${i % 250}`);
    }
    expect(loginTracker.trackedAccountEntries).toBeLessThanOrEqual(120);
    expect(loginTracker.trackedIpEntries).toBeLessThanOrEqual(120);

    const adminTracker = new AdminAuthLockoutTracker(5, 60_000, 100);
    for (let i = 0; i < 250; i += 1) {
      adminTracker.recordFailure(`192.0.2.${i}`);
    }
    expect(adminTracker.size).toBeLessThanOrEqual(100);
  });

  it('requireOpsAuth comparte lockout de fuerza bruta por IP con requireAdminAuth (429 ADMIN_RATE_LIMITED)', async () => {
    const attackerIp = '203.0.113.211';
    for (let i = 0; i < 5; i += 1) {
      const fail = await app.inject({
        method: 'GET',
        url: '/v1/ops/health',
        remoteAddress: attackerIp,
        headers: { 'x-admin-key': 'wrong-key' }
      });
      expect(fail.statusCode).toBe(401);
      expect(fail.json().error).toBe('UNAUTHORIZED_OPS');
    }
    // 6.º intento bloqueado tanto en /v1/ops como en /v1/admin
    const opsBlocked = await app.inject({
      method: 'GET',
      url: '/v1/ops/health',
      remoteAddress: attackerIp,
      headers: { 'x-admin-key': TEST_ADMIN_KEY }
    });
    expect(opsBlocked.statusCode).toBe(429);
    expect(opsBlocked.json().error).toBe('ADMIN_RATE_LIMITED');

    const adminBlocked = await app.inject({
      method: 'GET',
      url: '/v1/admin/analytics/overview',
      remoteAddress: attackerIp,
      headers: { 'x-admin-key': TEST_ADMIN_KEY }
    });
    expect(adminBlocked.statusCode).toBe(429);
    expect(adminBlocked.json().error).toBe('ADMIN_RATE_LIMITED');
  });

  it('POST /v1/admin/session emite cookie HttpOnly + CSRF, valida mutaciones y DELETE la revoca', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/v1/admin/session',
      remoteAddress: '198.51.100.220',
      payload: { apiKey: TEST_ADMIN_KEY }
    });
    expect(loginRes.statusCode).toBe(200);
    const { authenticated, csrfToken } = loginRes.json();
    expect(authenticated).toBe(true);
    expect(typeof csrfToken).toBe('string');
    const setCookie = String(loginRes.headers['set-cookie']);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');
    const cookiePair = setCookie.split(';')[0];

    // GET /v1/ops/health con cookie funciona
    const opsWithCookie = await app.inject({
      method: 'GET',
      url: '/v1/ops/health',
      remoteAddress: '198.51.100.220',
      headers: { cookie: cookiePair }
    });
    expect(opsWithCookie.statusCode).toBe(200);

    // Mutación con cookie SIN x-csrf-token -> 403 INVALID_CSRF_TOKEN
    const mutNoCsrf = await app.inject({
      method: 'POST',
      url: '/v1/ops/ugc/block',
      remoteAddress: '198.51.100.220',
      headers: { cookie: cookiePair },
      payload: { userId: outsiderId, reason: 'Prueba de protección CSRF' }
    });
    expect(mutNoCsrf.statusCode).toBe(403);
    expect(mutNoCsrf.json().error).toBe('INVALID_CSRF_TOKEN');

    // Mutación con cookie + x-csrf-token válido -> 200
    const mutWithCsrf = await app.inject({
      method: 'POST',
      url: '/v1/ops/ugc/block',
      remoteAddress: '198.51.100.220',
      headers: { cookie: cookiePair, 'x-csrf-token': csrfToken },
      payload: { userId: outsiderId, reason: 'Prueba de protección CSRF' }
    });
    expect(mutWithCsrf.statusCode).toBe(200);
    await app.inject({
      method: 'POST',
      url: '/v1/ops/ugc/unblock',
      remoteAddress: '198.51.100.220',
      headers: { cookie: cookiePair, 'x-csrf-token': csrfToken },
      payload: { userId: outsiderId }
    });

    // Logout sin x-csrf-token (ni Sec-Fetch-Site: same-origin) -> 403
    const logoutNoCsrf = await app.inject({
      method: 'DELETE',
      url: '/v1/admin/session',
      remoteAddress: '198.51.100.220',
      headers: { cookie: cookiePair }
    });
    expect(logoutNoCsrf.statusCode).toBe(403);
    expect(logoutNoCsrf.json().error).toBe('INVALID_CSRF_TOKEN');

    // Logout con x-csrf-token válido revoca la cookie
    const logoutRes = await app.inject({
      method: 'DELETE',
      url: '/v1/admin/session',
      remoteAddress: '198.51.100.220',
      headers: { cookie: cookiePair, 'x-csrf-token': csrfToken }
    });
    expect(logoutRes.statusCode).toBe(200);
    expect(String(logoutRes.headers['set-cookie'])).toContain('Max-Age=0');

    // Replay de la cookie revocada -> 401
    const replayRes = await app.inject({
      method: 'GET',
      url: '/v1/ops/health',
      remoteAddress: '198.51.100.220',
      headers: { cookie: cookiePair }
    });
    expect(replayRes.statusCode).toBe(401);
  });

  it('valida /soportAdminrbs/{css,js}/:filename contra path traversal', async () => {
    const badCss = await app.inject({
      method: 'GET',
      url: '/soportAdminrbs/css/..%2Fsecret.css'
    });
    expect(badCss.statusCode).toBe(400);
    expect(badCss.json().error).toBe('INVALID_ASSET_NAME');

    const badJs = await app.inject({
      method: 'GET',
      url: '/soportAdminrbs/js/foo..bar.js'
    });
    expect(badJs.statusCode).toBe(400);
    expect(badJs.json().error).toBe('INVALID_ASSET_NAME');
  });

  it('POST /v1/public/support/report valida, aplica honeypot silencioso y rate-limit por IP', async () => {
    const ip = `203.0.113.${Math.floor(Math.random() * 100) + 10}`;
    // 1. Validación Zod -> 400
    const bad = await app.inject({
      method: 'POST',
      url: '/v1/public/support/report',
      remoteAddress: ip,
      payload: { subject: 'x', message: 'corto' }
    });
    expect(bad.statusCode).toBe(400);

    // 2. Honeypot lleno -> 202 sin insertar en BD
    const beforeCount = Number(
      (await db.query<{ c: string }>(`SELECT COUNT(*) AS c FROM support_reports WHERE subject = 'Bot Subject'`)).rows[0].c
    );
    const bot = await app.inject({
      method: 'POST',
      url: '/v1/public/support/report',
      remoteAddress: ip,
      payload: {
        subject: 'Bot Subject',
        message: 'Este es un mensaje automatizado de un bot malicioso.',
        website: 'https://spam.invalid'
      }
    });
    expect(bot.statusCode).toBe(202);
    const afterCount = Number(
      (await db.query<{ c: string }>(`SELECT COUNT(*) AS c FROM support_reports WHERE subject = 'Bot Subject'`)).rows[0].c
    );
    expect(afterCount).toBe(beforeCount);

    // 3. 3 reportes válidos (límite configurado = 3) -> 201, 4.º -> 429
    const createdIds: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const ok = await app.inject({
        method: 'POST',
        url: '/v1/public/support/report',
        remoteAddress: ip,
        payload: {
          subject: `Reporte público ${i}`,
          message: 'Descripción suficientemente detallada de una incidencia real.',
          contactEmail: 'biker@rbs.test'
        }
      });
      expect(ok.statusCode).toBe(201);
      createdIds.push(ok.json().reportId);
    }
    const limited = await app.inject({
      method: 'POST',
      url: '/v1/public/support/report',
      remoteAddress: ip,
      payload: {
        subject: 'Reporte excedido',
        message: 'Este cuarto reporte debe recibir 429 por límite horario.'
      }
    });
    expect(limited.statusCode).toBe(429);

    await db.query(`DELETE FROM support_reports WHERE id = ANY($1::uuid[])`, [createdIds]);
    await db.query(`DELETE FROM rate_limit_events WHERE scope = 'public_support_report' AND ip = $1`, [ip]);
  });

  it('GET /v1/users/me omite blobs Base64 por defecto, soporta ?includePhotoBase64=true y foto sirve ETag/304', async () => {
    const up = await app.inject({
      method: 'POST',
      url: '/v1/users/photo',
      headers: { authorization: `Bearer ${leaderToken}` },
      payload: { photoBase64: VALID_WEBP.toString('base64') }
    });
    expect(up.statusCode).toBe(200);

    const meDefault = await app.inject({
      method: 'GET',
      url: '/v1/users/me',
      headers: { authorization: `Bearer ${leaderToken}` }
    });
    expect(meDefault.statusCode).toBe(200);
    expect(meDefault.json().photoUrl).toBe(`/v1/users/photo/${leaderId}`);
    expect(meDefault.json().photoBase64).toBeNull();

    const meInline = await app.inject({
      method: 'GET',
      url: '/v1/users/me?includePhotoBase64=true',
      headers: { authorization: `Bearer ${leaderToken}` }
    });
    expect(meInline.statusCode).toBe(200);
    expect(meInline.json().photoBase64).toBe(VALID_WEBP.toString('base64'));

    const photo1 = await app.inject({ method: 'GET', url: `/v1/users/photo/${leaderId}` });
    expect(photo1.statusCode).toBe(200);
    expect(photo1.headers.etag).toBeDefined();
    expect(photo1.headers['cache-control']).toContain('max-age=86400');

    const photo304 = await app.inject({
      method: 'GET',
      url: `/v1/users/photo/${leaderId}`,
      headers: { 'if-none-match': String(photo1.headers.etag) }
    });
    expect(photo304.statusCode).toBe(304);
  });
});
