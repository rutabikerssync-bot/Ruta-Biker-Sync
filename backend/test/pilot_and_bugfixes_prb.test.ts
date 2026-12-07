import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { buildApp } from '../src/app.js';
import { createPgPool, runMigrations, type DbExecutor, type RlsDbExecutor } from '../src/db/pool.js';
import { withUserDb } from '../src/db/withUserDb.js';
import { ScryptConcurrencyLimiter, issueSessionToken } from '../src/lib/auth.js';
import { containsObjectionableContent } from '../src/lib/ugcFilter.js';
import { resolveClubRouteManifest } from '../src/lib/clubRouteManifest.js';
import { CredentialKeyring } from '../src/lib/credentials.js';
import { loginAdminAsCookie } from './helpers/adminSession.js';
import {
  isPilotOriginAllowed,
  parsePilotConfig,
  pilotRateLimitKey
} from '../src/lib/pilotAccess.js';
import { FcmService, FCM_MULTICAST_BATCH_SIZE } from '../src/lib/fcm.js';

const TEST_DB_URL =
  process.env.PG_TEST_URL ?? 'postgresql://rbs:rbs_dev_password@127.0.0.1:5433/rbs_test';
const TEST_ADMIN_KEY = 'prb-pilot-admin-key-2026';
const PILOT_KEY_OK = 'rbs-pilot-device-key-alpha-001';
const PILOT_KEY_REVOKED = 'rbs-pilot-device-key-revoked-002';

describe('PR B — Piloto, Snapshot Ops, Integridad de Datos y Correcciones Funcionales', () => {
  let db: DbExecutor;
  let normalApp: FastifyInstance;
  let pilotApp: FastifyInstance;

  beforeAll(async () => {
    db = createPgPool(TEST_DB_URL);
    await db.query('SELECT 1');
    await runMigrations(db);

    normalApp = await buildApp({
      db,
      env: { ...process.env, NODE_ENV: 'test', ADMIN_API_KEY: TEST_ADMIN_KEY },
      scryptOptions: { N: 1024, r: 8, p: 1 }
    });
    await normalApp.ready();

    pilotApp = await buildApp({
      db,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        ADMIN_API_KEY: TEST_ADMIN_KEY,
        RBS_PILOT_MODE: 'true',
        RBS_PILOT_ALLOWED_KEYS: `${PILOT_KEY_OK},${PILOT_KEY_REVOKED}`,
        RBS_PILOT_REVOKED_KEYS: PILOT_KEY_REVOKED,
        RBS_PILOT_PUBLIC_ORIGINS: 'https://piloto.rutabikersync.com',
        RBS_PILOT_BUILD: 'pilot-v1'
      },
      scryptOptions: { N: 1024, r: 8, p: 1 }
    });
    await pilotApp.ready();
  });

  afterAll(async () => {
    await normalApp?.close();
    await pilotApp?.close();
    await db?.end();
  });

  it('Pilot Access Gate: fail-closed, sin wildcard trycloudflare, sin bucket pilot:none y telemetría protegida', async () => {
    // 1. Fail-closed si RBS_PILOT_MODE=true sin claves
    expect(() => parsePilotConfig({ RBS_PILOT_MODE: 'true' })).toThrow(/fail-closed/i);

    // 2. Sin wildcard *.trycloudflare.com
    const cfg = parsePilotConfig({
      NODE_ENV: 'production',
      RBS_PILOT_ALLOWED_KEYS: PILOT_KEY_OK,
      RBS_PILOT_PUBLIC_ORIGINS: 'https://piloto.rutabikersync.com'
    });
    expect(isPilotOriginAllowed(cfg, 'https://piloto.rutabikersync.com')).toBe(true);
    expect(isPilotOriginAllowed(cfg, 'https://attacker.trycloudflare.com')).toBe(false);

    // 3. pilotRateLimitKey cae al fallback por IP si falta o es inválida la clave (no agrupa en pilot:none)
    const fakeReqNoKey = { headers: {}, ip: '198.51.100.5' } as never;
    const fakeReqBadKey = { headers: { 'x-rbs-pilot-key': 'invalid-key-value' }, ip: '198.51.100.6' } as never;
    const fakeReqGoodKey = { headers: { 'x-rbs-pilot-key': PILOT_KEY_OK }, ip: '198.51.100.7' } as never;
    expect(pilotRateLimitKey(cfg, fakeReqNoKey, () => '198.51.100.5')).toBe('198.51.100.5');
    expect(pilotRateLimitKey(cfg, fakeReqBadKey, () => '198.51.100.6')).toBe('198.51.100.6');
    expect(pilotRateLimitKey(cfg, fakeReqGoodKey, () => '198.51.100.7')).toMatch(/^pilot:[0-9a-f]{12}$/);

    // 4. Telemetría rechazada con 403 PILOT_MODE_DISABLED cuando el piloto está apagado
    const disabledWrite = await normalApp.inject({
      method: 'POST',
      url: '/v1/support/device-telemetry',
      payload: { kind: 'heartbeat', batteryPct: 80 }
    });
    expect(disabledWrite.statusCode).toBe(403);
    expect(disabledWrite.json().error).toBe('PILOT_MODE_DISABLED');

    const disabledLight = await normalApp.inject({
      method: 'GET',
      url: '/v1/support/devices/light'
    });
    expect(disabledLight.statusCode).toBe(403);
    expect(disabledLight.json().error).toBe('PILOT_MODE_DISABLED');

    // 5. En modo piloto: sin clave -> 401, revocada -> 403, válida -> 201 + redacción PII + lista sin stack/logs_tail
    const noKey = await pilotApp.inject({
      method: 'POST',
      url: '/v1/support/device-telemetry',
      payload: { kind: 'heartbeat' }
    });
    expect(noKey.statusCode).toBe(401);
    expect(noKey.json().error).toBe('PILOT_KEY_REQUIRED');

    const revoked = await pilotApp.inject({
      method: 'POST',
      url: '/v1/support/device-telemetry',
      headers: { 'x-rbs-pilot-key': PILOT_KEY_REVOKED },
      payload: { kind: 'heartbeat' }
    });
    expect(revoked.statusCode).toBe(403);
    expect(revoked.json().error).toBe('PILOT_KEY_REVOKED');

    const telemetryOk = await pilotApp.inject({
      method: 'POST',
      url: '/v1/support/device-telemetry',
      headers: { 'x-rbs-pilot-key': PILOT_KEY_OK },
      payload: {
        deviceModel: 'Pixel 8',
        batteryPct: 88,
        kind: 'error',
        severity: 'error',
        message: 'Error de red para rider@secret.com',
        stack: 'Error: boom at line 1',
        logsTail: 'token=supersecret123456'
      }
    });
    expect(telemetryOk.statusCode).toBe(201);
    const fp = telemetryOk.json().pilotKeyFp as string;

    const lightRes = await pilotApp.inject({
      method: 'GET',
      url: '/v1/support/devices/light',
      headers: { 'x-rbs-pilot-key': PILOT_KEY_OK }
    });
    expect(lightRes.statusCode).toBe(200);
    const lightDev = lightRes.json().devices.find((d: { pilot_key_fp: string }) => d.pilot_key_fp === fp);
    expect(lightDev).toBeDefined();
    expect(lightDev.last_error_short).toContain('[email-redacted]');
    expect(lightDev.last_error_stack).toBeUndefined();

    // Lista admin omite stack/logs_tail/last_error_stack
    const pilotAdmin = await loginAdminAsCookie(pilotApp, TEST_ADMIN_KEY, undefined, { 'x-rbs-pilot-key': PILOT_KEY_OK });
    const adminList = await pilotApp.inject({
      method: 'GET',
      url: '/v1/support/devices',
      headers: pilotAdmin.headers({ 'x-rbs-pilot-key': PILOT_KEY_OK })
    });
    expect(adminList.statusCode).toBe(200);
    const adminDev = adminList.json().devices.find((d: { pilot_key_fp: string }) => d.pilot_key_fp === fp);
    expect(adminDev.last_error_stack).toBeUndefined();
    const adminEv = adminList.json().events.find((e: { pilot_key_fp: string }) => e.pilot_key_fp === fp);
    expect(adminEv.stack).toBeUndefined();
    expect(adminEv.logs_tail).toBeUndefined();

    // Detalle por fingerprint valida formato 12-hex
    const badFp = await pilotApp.inject({
      method: 'GET',
      url: '/v1/support/devices/not-hex/events',
      headers: pilotAdmin.headers({ 'x-rbs-pilot-key': PILOT_KEY_OK })
    });
    expect(badFp.statusCode).toBe(400);

    const fpEvents = await pilotApp.inject({
      method: 'GET',
      url: `/v1/support/devices/${fp}/events`,
      headers: pilotAdmin.headers({ 'x-rbs-pilot-key': PILOT_KEY_OK })
    });
    expect(fpEvents.statusCode).toBe(200);
    expect(fpEvents.json().events[0].logs_tail).toContain('[redacted]');

    await db.query(`DELETE FROM pilot_devices WHERE pilot_key_fp = $1`, [fp]);
  });

  it('GET /v1/ops/snapshot devuelve 6 paneles en 1 petición y soporta ETag / 304 Not Modified', async () => {
    const normalAdmin = await loginAdminAsCookie(normalApp, TEST_ADMIN_KEY);
    const first = await normalApp.inject({
      method: 'GET',
      url: '/v1/ops/snapshot',
      headers: normalAdmin.headers()
    });
    expect(first.statusCode).toBe(200);
    const body = first.json();
    expect(body).toHaveProperty('health');
    expect(body).toHaveProperty('metrics');
    expect(body).toHaveProperty('alerts');
    expect(body).toHaveProperty('ugcReports');
    expect(body).toHaveProperty('ugcBlocked');
    expect(body).toHaveProperty('publicRides');
    expect(first.headers.etag).toMatch(/^"ops-[0-9a-f]{20}"$/);

    const second = await normalApp.inject({
      method: 'GET',
      url: '/v1/ops/snapshot',
      headers: normalAdmin.headers({
        'if-none-match': String(first.headers.etag)
      })
    });
    expect(second.statusCode).toBe(304);
  });

  it('handleExecuteTransfer completa transferencia con state="completed" respetando el CHECK de Postgres', async () => {
    const suffix = randomUUID().slice(0, 8);
    const fromUid = randomUUID();
    const toUid = randomUUID();
    const grpId = randomUUID();
    const transferId = randomUUID();

    await db.query(
      `INSERT INTO users (id, email, display_name, country_code, account_type, status)
       VALUES ($1, $2, 'From Leader', 'MX', 'leader', 'active'),
              ($3, $4, 'To Leader', 'MX', 'leader', 'active')`,
      [fromUid, `tr-from-${suffix}@rbs.test`, toUid, `tr-to-${suffix}@rbs.test`]
    );
    await db.query(
      `INSERT INTO groups (id, country_code, name, name_normalized, logo_phash, principal_leader, status)
       VALUES ($1, 'MX', $2, $3, $4, $5, 'active')`,
      [grpId, `Tr Club ${suffix}`, `trclub${suffix}`, Buffer.alloc(8, 5), fromUid]
    );
    await db.query(
      `INSERT INTO group_leaders (group_id, user_id, is_principal, club_role)
       VALUES ($1, $2, true, 'Presidente')`,
      [grpId, fromUid]
    );
    await db.query(
      `INSERT INTO group_transfers (id, group_id, from_user, to_user, state, executes_at)
       VALUES ($1, $2, $3, $4, 'accepted', now() - interval '1 hour')`,
      [transferId, grpId, fromUid, toUid]
    );

    const token = issueSessionToken(fromUid, 'access').token;
    const res = await normalApp.inject({
      method: 'POST',
      url: `/v1/transfers/${transferId}/execute`,
      headers: { authorization: `Bearer ${token}` }
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().state).toBe('completed');
    expect(res.json().newPrincipalLeader).toBe(toUid);

    const dbRow = await db.query<{ state: string }>(`SELECT state FROM group_transfers WHERE id = $1`, [transferId]);
    expect(dbRow.rows[0].state).toBe('completed');

    await db.query(`DELETE FROM group_transfers WHERE id = $1`, [transferId]);
    await db.query(`DELETE FROM group_leaders WHERE group_id = $1`, [grpId]);
    await db.query(`DELETE FROM groups WHERE id = $1`, [grpId]);
    await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[fromUid, toUid]]);
  });

  it('0033 triggers: transición a GANG usa club_role case-insensitive y activación también', async () => {
    const suffix = randomUUID().slice(0, 8);
    const u1 = randomUUID();
    const u2 = randomUUID();
    const u3 = randomUUID();
    const grpId = randomUUID();

    await db.query(
      `INSERT INTO users (id, email, display_name, country_code, account_type, status)
       VALUES ($1, $2, 'P1', 'MX', 'leader', 'active'),
              ($3, $4, 'P2', 'MX', 'member', 'active'),
              ($5, $6, 'P3', 'MX', 'member', 'active')`,
      [u1, `trg1-${suffix}@rbs.test`, u2, `trg2-${suffix}@rbs.test`, u3, `trg3-${suffix}@rbs.test`]
    );
    await db.query(
      `INSERT INTO groups (id, country_code, name, name_normalized, logo_phash, principal_leader, status, tier, created_at)
       VALUES ($1, 'MX', $2, $3, $4, $5, 'suspended', 'MG', now() - interval '200 days')`,
      [grpId, `Trg Club ${suffix}`, `trgclub${suffix}`, Buffer.alloc(8, 7), u1]
    );
    await db.query(
      `INSERT INTO group_leaders (group_id, user_id, is_principal, club_role)
       VALUES ($1, $2, true, 'presidente')`,
      [grpId, u1]
    );
    // Activación acepta 'presidente' en minúsculas
    await db.query(`UPDATE groups SET status = 'active' WHERE id = $1`, [grpId]);

    // Transición a GANG sin los 3 cargos falla
    await expect(
      db.query(`UPDATE groups SET tier = 'GANG' WHERE id = $1`, [grpId])
    ).rejects.toThrow(/RULES R3.4/);

    // Agregar cargos canónicos 'vice' y 'sargento_armas' -> transición a GANG tiene éxito
    await db.query(
      `INSERT INTO memberships (id, group_id, user_id, status_kind, club_role, invite_state, accepted_at)
       VALUES ($1, $2, $3, 'full', 'vice', 'accepted', now()),
              ($4, $2, $5, 'full', 'sargento_armas', 'accepted', now())`,
      [randomUUID(), grpId, u2, randomUUID(), u3]
    );
    await db.query(`UPDATE groups SET tier = 'GANG' WHERE id = $1`, [grpId]);
    const check = await db.query<{ tier: string }>(`SELECT tier FROM groups WHERE id = $1`, [grpId]);
    expect(check.rows[0].tier).toBe('GANG');

    await db.query(`DELETE FROM memberships WHERE group_id = $1`, [grpId]);
    await db.query(`DELETE FROM group_leaders WHERE group_id = $1`, [grpId]);
    await db.query(`DELETE FROM groups WHERE id = $1`, [grpId]);
    await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[u1, u2, u3]]);
  });

  it('GDPR revocación de consentimiento bloquea FCM y SOS, y DELETE /v1/users/me borra blobs y tablas personales', async () => {
    const suffix = randomUUID().slice(0, 8);
    const uid = randomUUID();
    await db.query(
      `INSERT INTO users (id, email, display_name, country_code, account_type, status,
                          photo_blob, motorcycle_photo_blob, motorcycle_brand, motorcycle_model, sos_public_key)
       VALUES ($1, $2, 'GDPR Rider', 'MX', 'member', 'active', $3, $3, 'Yamaha', 'MT-09', $4)`,
      [uid, `gdpr-${suffix}@rbs.test`, Buffer.from('fake-photo-bytes'), Buffer.alloc(32, 9)]
    );
    await db.query(`INSERT INTO fcm_tokens (user_id, token, platform) VALUES ($1, $2, 'android')`, [
      uid,
      `fcm-tok-${suffix}`
    ]);
    await db.query(
      `INSERT INTO ephemeral_telemetry (user_id, lat, lng, heading, speed, recorded_at, created_at)
       VALUES ($1, 10.5, -66.9, 0, 0, now(), now())`,
      [uid]
    );
    await db.query(
      `INSERT INTO user_bike_garage (user_id, garage_state) VALUES ($1, $2::jsonb)`,
      [uid, JSON.stringify({ bikes: [{ brand: 'Yamaha', model: 'MT-09' }] })]
    );

    const token = issueSessionToken(uid, 'access').token;

    // 1. Conceder y luego revocar notifications y emergency_package
    await normalApp.inject({
      method: 'POST',
      url: '/v1/users/me/consents',
      headers: { authorization: `Bearer ${token}` },
      payload: { kind: 'notifications', granted: true }
    });
    await normalApp.inject({
      method: 'POST',
      url: '/v1/users/me/consents',
      headers: { authorization: `Bearer ${token}` },
      payload: { kind: 'notifications', granted: false }
    });
    const fcm = new FcmService();
    const activeTokens = await fcm.getActiveTokensByUsers(db, [uid]);
    expect(activeTokens).toHaveLength(0);

    await normalApp.inject({
      method: 'POST',
      url: '/v1/users/me/consents',
      headers: { authorization: `Bearer ${token}` },
      payload: { kind: 'emergency_package', granted: true }
    });
    await normalApp.inject({
      method: 'POST',
      url: '/v1/users/me/consents',
      headers: { authorization: `Bearer ${token}` },
      payload: { kind: 'emergency_package', granted: false }
    });
    const sosDenied = await normalApp.inject({
      method: 'POST',
      url: '/v1/sos',
      headers: { authorization: `Bearer ${token}` },
      payload: { latitude: 10.5, longitude: -66.9 }
    });
    expect(sosDenied.statusCode).toBe(403);
    expect(sosDenied.json().error).toBe('EMERGENCY_PACKAGE_CONSENT_REQUIRED');

    // 2. DELETE /v1/users/me limpia blobs y tablas personales
    const delRes = await normalApp.inject({
      method: 'DELETE',
      url: '/v1/users/me',
      headers: { authorization: `Bearer ${token}` }
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().deleted).toBe(true);

    const userRow = (
      await db.query(
        `SELECT status, photo_blob, motorcycle_photo_blob, motorcycle_brand, sos_public_key
         FROM users WHERE id = $1`,
        [uid]
      )
    ).rows[0];
    expect(userRow.status).toBe('deleted');
    expect(userRow.photo_blob).toBeNull();
    expect(userRow.motorcycle_photo_blob).toBeNull();
    expect(userRow.motorcycle_brand).toBeNull();
    expect(userRow.sos_public_key).toBeNull();

    const fcmLeft = await db.query(`SELECT 1 FROM fcm_tokens WHERE user_id = $1`, [uid]);
    const telLeft = await db.query(`SELECT 1 FROM ephemeral_telemetry WHERE user_id = $1`, [uid]);
    const garLeft = await db.query(`SELECT 1 FROM user_bike_garage WHERE user_id = $1`, [uid]);
    expect(fcmLeft.rows).toHaveLength(0);
    expect(telLeft.rows).toHaveLength(0);
    expect(garLeft.rows).toHaveLength(0);

    await db.query(`DELETE FROM consents WHERE user_id = $1`, [uid]);
  });

  it('ugcFilter normaliza "coño" -> "cono", withUserDb destruye cliente en fallo de ROLLBACK, y ScryptConcurrencyLimiter no abre hueco', async () => {
    expect(containsObjectionableContent('Esto es un coño increíble')).toBe(true);
    expect(containsObjectionableContent('Que cono pasa')).toBe(true);
    expect(containsObjectionableContent('Rodada pacífica al Ávila')).toBe(false);

    // withUserDb destroy client when ROLLBACK throws
    let releasedWithDestroy: boolean | undefined;
    const fakeClient = {
      async query(sql: string) {
        if (sql === 'ROLLBACK') throw new Error('connection terminated');
        return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] };
      },
      release(err?: boolean) {
        releasedWithDestroy = err;
      }
    } as unknown as PoolClient;
    const fakePool: RlsDbExecutor = {
      query: async () => ({ rows: [], command: '', rowCount: 0, oid: 0, fields: [] }),
      end: async () => {},
      connect: async () => fakeClient
    };
    await expect(
      withUserDb(fakePool, randomUUID(), async () => {
        throw new Error('query failed');
      })
    ).rejects.toThrow('query failed');
    expect(releasedWithDestroy).toBe(true);

    // ScryptConcurrencyLimiter direct slot handoff never exceeds maxConcurrent
    const limiter = new ScryptConcurrencyLimiter(2, 20);
    let inFlight = 0;
    let peak = 0;
    await Promise.all(
      Array.from({ length: 12 }, () =>
        limiter.run(async () => {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          await new Promise((r) => setTimeout(r, 5));
          inFlight -= 1;
        })
      )
    );
    expect(peak).toBeLessThanOrEqual(2);
    expect(limiter.activeCount).toBe(0);
    expect(limiter.queuedCount).toBe(0);
  });

  it('clubRouteManifest verifica autorización antes de escribir secreto y no escribe en GETs repetidos', async () => {
    const suffix = randomUUID().slice(0, 8);
    const leaderUid = randomUUID();
    const outsiderUid = randomUUID();
    const grpId = randomUUID();
    const routeId = randomUUID();

    await db.query(
      `INSERT INTO users (id, email, display_name, country_code, account_type, status)
       VALUES ($1, $2, 'Man Leader', 'MX', 'leader', 'active'),
              ($3, $4, 'Man Outsider', 'MX', 'member', 'active')`,
      [leaderUid, `man-l-${suffix}@rbs.test`, outsiderUid, `man-o-${suffix}@rbs.test`]
    );
    await db.query(
      `INSERT INTO groups (id, country_code, name, name_normalized, logo_phash, principal_leader, status)
       VALUES ($1, 'MX', $2, $3, $4, $5, 'active')`,
      [grpId, `Man Club ${suffix}`, `manclub${suffix}`, Buffer.alloc(8, 11), leaderUid]
    );
    await db.query(
      `INSERT INTO group_leaders (group_id, user_id, is_principal) VALUES ($1, $2, true)`,
      [grpId, leaderUid]
    );
    const rlsDb = db as RlsDbExecutor;
    await withUserDb(rlsDb, leaderUid, async (client) => {
      await client.query(
        `INSERT INTO club_routes (id, group_id, created_by, title, starts_at, manifest_ride_secret_key_hex, manifest_issued_at)
         VALUES ($1, $2, $3, 'Ruta Manifest', now() + interval '1 day', NULL, NULL)`,
        [routeId, grpId, leaderUid]
      );
    });

    const kr = new CredentialKeyring('man-k1');
    // 1. Outsider recibe forbidden y NO escribe manifest_ride_secret_key_hex
    const denied = await withUserDb(rlsDb, leaderUid, async (client) => {
      const clientExec: DbExecutor = { query: client.query.bind(client), end: async () => {} };
      return resolveClubRouteManifest(clientExec, routeId, outsiderUid, kr);
    });
    expect(denied.kind).toBe('forbidden');
    const afterDenied = await withUserDb(rlsDb, leaderUid, async (client) =>
      client.query<{ manifest_ride_secret_key_hex: string | null }>(
        `SELECT manifest_ride_secret_key_hex FROM club_routes WHERE id = $1`,
        [routeId]
      )
    );
    expect(afterDenied.rows[0].manifest_ride_secret_key_hex).toBeNull();

    // 2. Líder autorizado genera el secreto la 1.ª vez
    const ok1 = await withUserDb(rlsDb, leaderUid, async (client) => {
      const clientExec: DbExecutor = { query: client.query.bind(client), end: async () => {} };
      return resolveClubRouteManifest(clientExec, routeId, leaderUid, kr);
    });
    expect(ok1.kind).toBe('ok');

    // 3. 2.º GET no ejecuta ningún UPDATE sobre club_routes
    let updateCount = 0;
    const ok2 = await withUserDb(rlsDb, leaderUid, async (client) => {
      const spyDb: DbExecutor = {
        async query(text, values) {
          if (/^\s*UPDATE\s+club_routes/i.test(text)) updateCount += 1;
          return client.query(text, values);
        },
        async end() {}
      };
      return resolveClubRouteManifest(spyDb, routeId, leaderUid, kr);
    });
    expect(ok2.kind).toBe('ok');
    expect(updateCount).toBe(0);

    await withUserDb(rlsDb, leaderUid, async (client) => {
      await client.query(`DELETE FROM club_routes WHERE id = $1`, [routeId]);
    });
    await db.query(`DELETE FROM group_leaders WHERE group_id = $1`, [grpId]);
    await db.query(`DELETE FROM groups WHERE id = $1`, [grpId]);
    await db.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[leaderUid, outsiderUid]]);
  });

  it('FCM batch size constant es 500 y POST /v1/notifications/send rechaza > 200 destinatarios', async () => {
    expect(FCM_MULTICAST_BATCH_SIZE).toBe(500);
    const uid = randomUUID();
    const token = issueSessionToken(uid, 'access').token;
    const tooMany = Array.from({ length: 201 }, () => randomUUID());
    const res = await normalApp.inject({
      method: 'POST',
      url: '/v1/notifications/send',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        type: 'DIRECT_MESSAGE',
        groupId: randomUUID(),
        messageId: randomUUID(),
        recipientUserIds: tooMany
      }
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('VALIDATION_ERROR');
  });
});
