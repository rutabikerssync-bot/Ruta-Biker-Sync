import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import type { DbExecutor } from '../src/db/pool.js';
import {
  ADMIN_SESSION_COOKIE_NAME,
  ADMIN_SESSION_TTL_SECONDS,
  issueAdminSession,
  pruneExpiredRevokedJtis,
  verifyAdminSessionCookie
} from '../src/lib/adminAuth.js';

const TEST_ADMIN_KEY = 'super-secret-admin-key-hardening-2026';

describe('Endurecimiento de sesión admin (Ítem 5/7: TTL 30m, dual 400, purga jti, log deprecación)', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const db: DbExecutor = {
      async query() {
        return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] };
      },
      async end() {}
    };
    app = await buildApp({
      db,
      env: { NODE_ENV: 'test', ADMIN_API_KEY: TEST_ADMIN_KEY }
    });
    await app.ready();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  it('T1: TTL de sesión administrativa es 30 minutos (1800 s) en constante, issueAdminSession y Set-Cookie', async () => {
    expect(ADMIN_SESSION_TTL_SECONDS).toBe(1800);

    const session = issueAdminSession(TEST_ADMIN_KEY, 1_700_000_000);
    expect(session.maxAgeSeconds).toBe(1800);

    const loginRes = await app.inject({
      method: 'POST',
      url: '/v1/admin/session',
      remoteAddress: '198.51.100.11',
      payload: { apiKey: TEST_ADMIN_KEY }
    });
    expect(loginRes.statusCode).toBe(200);
    expect(String(loginRes.headers['set-cookie'])).toContain('Max-Age=1800');
  });

  it('T2: cookie firmada con issueAdminSession expirada hace 1s es rechazada por exp (no por firma) -> 401', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const expiredSession = issueAdminSession(TEST_ADMIN_KEY, nowSec - 1801);

    // Firma HMAC es 100% válida 2 segundos antes de nowSec
    const stillValidEarlier = verifyAdminSessionCookie(
      expiredSession.cookieValue,
      TEST_ADMIN_KEY,
      nowSec - 2
    );
    expect(stillValidEarlier).not.toBeNull();

    // A nowSec exacto ya está expirada (exp = nowSec - 1)
    expect(verifyAdminSessionCookie(expiredSession.cookieValue, TEST_ADMIN_KEY, nowSec)).toBeNull();

    const cookieHeader = `${ADMIN_SESSION_COOKIE_NAME}=${encodeURIComponent(expiredSession.cookieValue)}`;
    const res = await app.inject({
      method: 'GET',
      url: '/v1/ops/health',
      remoteAddress: '198.51.100.12',
      headers: { cookie: cookieHeader }
    });
    expect(res.statusCode).toBe(401);
  });

  it('T3: rechaza autenticación dual cookie + x-admin-key con 400 AMBIGUOUS_ADMIN_AUTH', async () => {
    const session = issueAdminSession(TEST_ADMIN_KEY);
    const cookieHeader = `${ADMIN_SESSION_COOKIE_NAME}=${encodeURIComponent(session.cookieValue)}`;

    const res = await app.inject({
      method: 'GET',
      url: '/v1/ops/health',
      remoteAddress: '198.51.100.13',
      headers: {
        cookie: cookieHeader,
        'x-admin-key': TEST_ADMIN_KEY
      }
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('AMBIGUOUS_ADMIN_AUTH');
  });

  it('T4: rechaza autenticación dual cookie + Authorization: Bearer con 400 AMBIGUOUS_ADMIN_AUTH', async () => {
    const session = issueAdminSession(TEST_ADMIN_KEY);
    const cookieHeader = `${ADMIN_SESSION_COOKIE_NAME}=${encodeURIComponent(session.cookieValue)}`;

    const res = await app.inject({
      method: 'GET',
      url: '/v1/ops/health',
      remoteAddress: '198.51.100.14',
      headers: {
        cookie: cookieHeader,
        authorization: `Bearer ${TEST_ADMIN_KEY}`
      }
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('AMBIGUOUS_ADMIN_AUTH');
  });

  it('T5: pruneExpiredRevokedJtis purga jtis expirados del Map y DELETE /v1/admin/session bloquea replay', async () => {
    const store = new Map<string, number>([
      ['jti-expired-1', 1000],
      ['jti-expired-2', 1500],
      ['jti-expired-3', 2000]
    ]);
    pruneExpiredRevokedJtis(store, 2000);
    expect(store.size).toBe(0);

    const mixed = new Map<string, number>([
      ['jti-old-1', 1999],
      ['jti-old-2', 2000],
      ['jti-live', 2500]
    ]);
    pruneExpiredRevokedJtis(mixed, 2000);
    expect(mixed.size).toBe(1);
    expect(mixed.has('jti-live')).toBe(true);

    // Flujo real de revocación en DELETE /v1/admin/session + bloqueo de replay
    const loginRes = await app.inject({
      method: 'POST',
      url: '/v1/admin/session',
      remoteAddress: '198.51.100.15',
      payload: { apiKey: TEST_ADMIN_KEY }
    });
    expect(loginRes.statusCode).toBe(200);
    const { csrfToken } = loginRes.json() as { csrfToken: string };
    const cookiePair = String(loginRes.headers['set-cookie']).split(';')[0];

    const logoutRes = await app.inject({
      method: 'DELETE',
      url: '/v1/admin/session',
      remoteAddress: '198.51.100.15',
      headers: { cookie: cookiePair, 'x-csrf-token': csrfToken }
    });
    expect(logoutRes.statusCode).toBe(200);

    const replayRes = await app.inject({
      method: 'GET',
      url: '/v1/ops/health',
      remoteAddress: '198.51.100.15',
      headers: { cookie: cookiePair }
    });
    expect(replayRes.statusCode).toBe(401);
  });

  it('T6: emite console.warn de deprecación al autenticar con x-admin-key válida sin filtrar la clave', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await app.inject({
      method: 'GET',
      url: '/v1/ops/health',
      remoteAddress: '198.51.100.16',
      headers: { 'x-admin-key': TEST_ADMIN_KEY }
    });
    expect(res.statusCode).toBe(200);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const loggedMessage = String(warnSpy.mock.calls[0]?.[0] ?? '');
    expect(loggedMessage).toMatch(/DEPRECATED/i);
    expect(loggedMessage).not.toContain(TEST_ADMIN_KEY);
  });

  it('T7: NO emite console.warn de deprecación cuando x-admin-key es inválida', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await app.inject({
      method: 'GET',
      url: '/v1/ops/health',
      remoteAddress: '198.51.100.17',
      headers: { 'x-admin-key': 'wrong-admin-key' }
    });
    expect(res.statusCode).toBe(401);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('T8: DELETE /v1/admin/session con Content-Type application/json y body vacío devuelve 400 FST_ERR_CTP_EMPTY_JSON_BODY y api.js no envía Content-Type en DELETE', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/v1/admin/session',
      remoteAddress: '198.51.100.18',
      payload: { apiKey: TEST_ADMIN_KEY }
    });
    expect(loginRes.statusCode).toBe(200);
    const { csrfToken } = loginRes.json() as { csrfToken: string };
    const cookiePair = String(loginRes.headers['set-cookie']).split(';')[0];

    // Aserción A: contrato explícito de Fastify para DELETE con Content-Type: application/json y body vacío
    const emptyJsonLogout = await app.inject({
      method: 'DELETE',
      url: '/v1/admin/session',
      remoteAddress: '198.51.100.18',
      headers: {
        cookie: cookiePair,
        'x-csrf-token': csrfToken,
        'content-type': 'application/json'
      },
      payload: ''
    });
    expect(emptyJsonLogout.statusCode).toBe(400);
    expect(emptyJsonLogout.json().error).toBe('FST_ERR_CTP_EMPTY_JSON_BODY');

    // Aserción B: el cliente api.js no envía Content-Type ni body en DELETE /v1/admin/session
    const backendRoot = fileURLToPath(new URL('..', import.meta.url));
    const apiJs = readFileSync(path.join(backendRoot, 'public', 'js', 'api.js'), 'utf8');
    const destroyMatch = apiJs.match(/async\s+destroySession\s*\([\s\S]*?(?=\n\s*async\s+|\n\}\s*$)/);
    expect(destroyMatch, 'destroySession() debe existir en public/js/api.js').not.toBeNull();
    const destroyBlock = destroyMatch![0];
    expect(destroyBlock).toContain("method: 'DELETE'");
    expect(destroyBlock).not.toMatch(/content-type/i);
    expect(destroyBlock).not.toMatch(/\bbody\s*:/);

    const httpJs = readFileSync(path.join(backendRoot, 'public', 'js', 'lib', 'http.js'), 'utf8');
    expect(httpJs).toContain("if (body !== undefined && body !== null");
    expect(httpJs).toContain("finalHeaders['Content-Type'] = 'application/json'");
  });
});
