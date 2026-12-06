import { Writable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newDb } from 'pg-mem';
import { buildApp } from '../src/app.js';
import { verifySessionToken } from '../src/lib/auth.js';
import {
  createGoogleIdTokenVerifier,
  GoogleAuthError,
  type GoogleIdTokenClientLike,
  type VerifiedGoogleIdentity
} from '../src/lib/googleAuth.js';
import type { DbExecutor } from '../src/db/pool.js';

const TEST_WEB_CLIENT_ID = 'test-google-web-client-12345.apps.googleusercontent.com';

function createAuthMemDb(): DbExecutor {
  const mem = newDb();
  mem.public.registerFunction({
    name: 'gen_random_uuid',
    returns: 'uuid' as never,
    implementation: () => randomUUID(),
    impure: true
  });
  mem.public.none(`
    CREATE TABLE users (
      id UUID PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT,
      display_name TEXT,
      country_code CHAR(2) NOT NULL,
      account_type TEXT NOT NULL,
      bike_model TEXT,
      map_color TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE rank_progress (
      user_id UUID PRIMARY KEY REFERENCES users(id),
      valid_rides INT NOT NULL DEFAULT 0
    );
    CREATE TABLE consents (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id),
      group_id UUID,
      kind TEXT NOT NULL,
      granted BOOLEAN NOT NULL,
      policy_version TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      revoked_at TIMESTAMPTZ
    );
    CREATE TABLE refresh_tokens (
      token_hash TEXT PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ,
      replaced_by_hash TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE audit_log (
      id SERIAL PRIMARY KEY,
      actor UUID,
      action TEXT NOT NULL,
      target_type TEXT,
      target_id UUID,
      detail JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE rate_limit_events (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      scope VARCHAR(32) NOT NULL,
      ip VARCHAR(64) NOT NULL,
      user_id UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  const { Pool } = mem.adapters.createPg();
  return new Pool() as unknown as DbExecutor;
}

function makeMockClient(payload: Record<string, unknown> | null): GoogleIdTokenClientLike {
  return {
    verifyIdToken: async () => ({
      getPayload: () => payload as ReturnType<Awaited<ReturnType<GoogleIdTokenClientLike['verifyIdToken']>>['getPayload']>
    })
  };
}

describe('POST /v1/auth/google — Google ID Token Auth (P0)', () => {
  let db: DbExecutor;

  beforeAll(() => {
    db = createAuthMemDb();
  });

  afterAll(async () => {
    // pg-mem in-memory pool needs no external teardown
  });

  it('T1: idToken válido (usuario nuevo) → 200, crea usuario/consents/rank_progress y emite tokens', async () => {
    const app = await buildApp({
      db,
      logger: false,
      googleTokenVerifier: async (): Promise<VerifiedGoogleIdentity> => ({
        sub: 'google-sub-t1',
        email: 'nuevo.piloto@gmail.com',
        displayName: 'Nuevo Piloto',
        emailVerified: true
      })
    });

    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/google',
      remoteAddress: '198.51.100.10',
      payload: {
        idToken: 'valid-google-id-token-t1-0123456789',
        countryCode: 'CO',
        acceptedTermsAndConvivencia: true,
        isAdultConfirmed: true,
        policyVersion: '2026-04'
      }
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.user.email).toBe('nuevo.piloto@gmail.com');
    expect(body.user.displayName).toBe('Nuevo Piloto');
    expect(body.user.countryCode).toBe('CO');
    expect(body.user.accountType).toBe('member');

    const verifiedAccess = verifySessionToken(body.accessToken, undefined, 'access');
    const verifiedRefresh = verifySessionToken(body.refreshToken, undefined, 'refresh');
    expect(verifiedAccess?.sub).toBe(body.user.id);
    expect(verifiedRefresh?.sub).toBe(body.user.id);

    const consentRows = await db.query<{ policy_version: string; granted: boolean }>(
      `SELECT policy_version, granted FROM consents WHERE user_id = $1 AND kind = 'terms'`,
      [body.user.id]
    );
    expect(consentRows.rows).toHaveLength(1);
    expect(consentRows.rows[0].policy_version).toBe('2026-04');
    expect(consentRows.rows[0].granted).toBe(true);

    const rtRows = await db.query(`SELECT token_hash FROM refresh_tokens WHERE user_id = $1`, [body.user.id]);
    expect(rtRows.rows.length).toBeGreaterThanOrEqual(1);

    await app.close();
  });

  it('T2: idToken válido (usuario existente) → 200, reutiliza el mismo user.id y emite nuevos tokens', async () => {
    const app = await buildApp({
      db,
      logger: false,
      googleTokenVerifier: async (): Promise<VerifiedGoogleIdentity> => ({
        sub: 'google-sub-t1',
        email: 'nuevo.piloto@gmail.com',
        displayName: 'Nuevo Piloto',
        emailVerified: true
      })
    });

    const beforeUsers = await db.query<{ id: string }>(
      `SELECT id FROM users WHERE LOWER(email) = LOWER($1)`,
      ['nuevo.piloto@gmail.com']
    );
    const existingId = beforeUsers.rows[0].id;

    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/google',
      remoteAddress: '198.51.100.11',
      payload: {
        idToken: 'valid-google-id-token-t2-0123456789',
        acceptedTermsAndConvivencia: true,
        isAdultConfirmed: true,
        policyVersion: '2026-04'
      }
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().user.id).toBe(existingId);

    const afterUsers = await db.query<{ id: string }>(
      `SELECT id FROM users WHERE LOWER(email) = LOWER($1)`,
      ['nuevo.piloto@gmail.com']
    );
    expect(afterUsers.rows).toHaveLength(1);

    await app.close();
  });

  it('T3: idToken inválido → 401 INVALID_GOOGLE_TOKEN y sin fuga de idToken ni email en respuesta ni logs', async () => {
    const fakeToken = 'eyJhbGciOiJSUzI1NiJ9.secret-id-token-payload-do-not-leak.sig999';
    const victimEmail = 'victima.secreta@gmail.com';
    const logLines: string[] = [];
    const logStream = new Writable({
      write(chunk, _encoding, callback) {
        logLines.push(chunk.toString('utf8'));
        callback();
      }
    });

    const app = await buildApp({
      db,
      logger: { level: 'warn', stream: logStream },
      googleTokenVerifier: async () => {
        throw new Error(`Signature invalid for ${victimEmail} token=${fakeToken}`);
      }
    });

    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/google',
      remoteAddress: '198.51.100.12',
      payload: {
        idToken: fakeToken,
        acceptedTermsAndConvivencia: true,
        isAdultConfirmed: true,
        policyVersion: '2026-04'
      }
    });

    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('INVALID_GOOGLE_TOKEN');

    const responseText = JSON.stringify(res.json());
    const capturedLogs = logLines.join('\n');
    expect(capturedLogs).toContain('INVALID_GOOGLE_TOKEN');
    expect(responseText).not.toContain(fakeToken);
    expect(responseText).not.toContain(victimEmail);
    expect(capturedLogs).not.toContain(fakeToken);
    expect(capturedLogs).not.toContain(victimEmail);

    await app.close();
  });

  it('T4: email_verified=false → 401 INVALID_GOOGLE_TOKEN', async () => {
    const verifier = createGoogleIdTokenVerifier(
      TEST_WEB_CLIENT_ID,
      makeMockClient({
        iss: 'https://accounts.google.com',
        aud: TEST_WEB_CLIENT_ID,
        sub: 'sub-unverified',
        email: 'unverified@gmail.com',
        email_verified: false,
        name: 'Unverified'
      })
    );

    const app = await buildApp({
      db,
      logger: false,
      googleTokenVerifier: verifier
    });

    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/google',
      remoteAddress: '198.51.100.13',
      payload: {
        idToken: 'unverified-email-token-0123456789',
        acceptedTermsAndConvivencia: true,
        isAdultConfirmed: true,
        policyVersion: '2026-04'
      }
    });

    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('INVALID_GOOGLE_TOKEN');
    await app.close();
  });

  it('T5a: aud incorrecta (distinta de GOOGLE_WEB_CLIENT_ID) → 401 INVALID_GOOGLE_TOKEN', async () => {
    const verifier = createGoogleIdTokenVerifier(
      TEST_WEB_CLIENT_ID,
      makeMockClient({
        iss: 'https://accounts.google.com',
        aud: 'other-attacker-client.apps.googleusercontent.com',
        sub: 'sub-wrong-aud',
        email: 'rider@gmail.com',
        email_verified: true,
        name: 'Rider'
      })
    );

    await expect(verifier('token-wrong-aud-0123456789')).rejects.toThrow(GoogleAuthError);

    const app = await buildApp({
      db,
      logger: false,
      googleTokenVerifier: verifier
    });

    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/google',
      remoteAddress: '198.51.100.14',
      payload: {
        idToken: 'token-wrong-aud-0123456789',
        acceptedTermsAndConvivencia: true,
        isAdultConfirmed: true,
        policyVersion: '2026-04'
      }
    });

    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('INVALID_GOOGLE_TOKEN');
    await app.close();
  });

  it('T5b: iss incorrecto (no accounts.google.com) → 401 INVALID_GOOGLE_TOKEN', async () => {
    const verifier = createGoogleIdTokenVerifier(
      TEST_WEB_CLIENT_ID,
      makeMockClient({
        iss: 'https://evil.example.com',
        aud: TEST_WEB_CLIENT_ID,
        sub: 'sub-wrong-iss',
        email: 'rider@gmail.com',
        email_verified: true,
        name: 'Rider'
      })
    );

    await expect(verifier('token-wrong-iss-0123456789')).rejects.toThrow(GoogleAuthError);

    const app = await buildApp({
      db,
      logger: false,
      googleTokenVerifier: verifier
    });

    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/google',
      remoteAddress: '198.51.100.15',
      payload: {
        idToken: 'token-wrong-iss-0123456789',
        acceptedTermsAndConvivencia: true,
        isAdultConfirmed: true,
        policyVersion: '2026-04'
      }
    });

    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('INVALID_GOOGLE_TOKEN');
    await app.close();
  });

  it('T6: rate limit excedido por IP → 429', async () => {
    const app = await buildApp({
      db,
      logger: false,
      rateLimitAuthMaxPerHour: 2,
      googleTokenVerifier: async () => {
        throw new GoogleAuthError('INVALID_GOOGLE_TOKEN');
      }
    });

    const payload = {
      idToken: 'rate-limit-token-0123456789',
      acceptedTermsAndConvivencia: true,
      isAdultConfirmed: true,
      policyVersion: '2026-04'
    };

    const r1 = await app.inject({ method: 'POST', url: '/v1/auth/google', remoteAddress: '198.51.100.99', payload });
    const r2 = await app.inject({ method: 'POST', url: '/v1/auth/google', remoteAddress: '198.51.100.99', payload });
    const r3 = await app.inject({ method: 'POST', url: '/v1/auth/google', remoteAddress: '198.51.100.99', payload });

    expect(r1.statusCode).toBe(401);
    expect(r2.statusCode).toBe(401);
    expect(r3.statusCode).toBe(429);

    await app.close();
  });

  it('T7: fail-closed sin GOOGLE_WEB_CLIENT_ID (503), validaciones explícitas (400/403) y cuenta inactiva (403)', async () => {
    // 7a. Fail-closed sin GOOGLE_WEB_CLIENT_ID en env
    const unconfiguredApp = await buildApp({
      db,
      logger: false,
      env: { ...process.env, NODE_ENV: 'test', GOOGLE_WEB_CLIENT_ID: '' }
    });
    const res503 = await unconfiguredApp.inject({
      method: 'POST',
      url: '/v1/auth/google',
      remoteAddress: '198.51.100.20',
      payload: {
        idToken: 'valid-shape-token-0123456789',
        acceptedTermsAndConvivencia: true,
        isAdultConfirmed: true,
        policyVersion: '2026-04'
      }
    });
    expect(res503.statusCode).toBe(503);
    expect(res503.json().error).toBe('GOOGLE_AUTH_NOT_CONFIGURED');
    await unconfiguredApp.close();

    // 7b. Validaciones explícitas y cuenta inactiva
    const suspendedId = randomUUID();
    await db.query(
      `INSERT INTO users (id, email, password_hash, display_name, country_code, account_type, map_color, status)
       VALUES ($1, $2, NULL, 'Suspended Rider', 'VE', 'member', '#FFB300', 'suspended')`,
      [suspendedId, 'suspended.google@gmail.com']
    );

    const app = await buildApp({
      db,
      logger: false,
      googleTokenVerifier: async (): Promise<VerifiedGoogleIdentity> => ({
        sub: 'sub-suspended',
        email: 'suspended.google@gmail.com',
        displayName: 'Suspended Rider',
        emailVerified: true
      })
    });

    // Sin isAdultConfirmed → 400 VALIDATION_ERROR
    const missingAdult = await app.inject({
      method: 'POST',
      url: '/v1/auth/google',
      remoteAddress: '198.51.100.21',
      payload: {
        idToken: 'valid-shape-token-0123456789',
        acceptedTermsAndConvivencia: true,
        policyVersion: '2026-04'
      }
    });
    expect(missingAdult.statusCode).toBe(400);
    expect(missingAdult.json().error).toBe('VALIDATION_ERROR');

    // isAdultConfirmed=false → 403 UNDERAGE_USER_BLOCKED
    const underage = await app.inject({
      method: 'POST',
      url: '/v1/auth/google',
      remoteAddress: '198.51.100.22',
      payload: {
        idToken: 'valid-shape-token-0123456789',
        acceptedTermsAndConvivencia: true,
        isAdultConfirmed: false,
        policyVersion: '2026-04'
      }
    });
    expect(underage.statusCode).toBe(403);
    expect(underage.json().error).toBe('UNDERAGE_USER_BLOCKED');

    // Sin policyVersion → 400 VALIDATION_ERROR
    const missingPolicy = await app.inject({
      method: 'POST',
      url: '/v1/auth/google',
      remoteAddress: '198.51.100.23',
      payload: {
        idToken: 'valid-shape-token-0123456789',
        acceptedTermsAndConvivencia: true,
        isAdultConfirmed: true
      }
    });
    expect(missingPolicy.statusCode).toBe(400);
    expect(missingPolicy.json().error).toBe('VALIDATION_ERROR');

    // acceptedTermsAndConvivencia ausente → 400 TERMS_REQUIRED
    const missingTerms = await app.inject({
      method: 'POST',
      url: '/v1/auth/google',
      remoteAddress: '198.51.100.24',
      payload: {
        idToken: 'valid-shape-token-0123456789',
        isAdultConfirmed: true,
        policyVersion: '2026-04'
      }
    });
    expect(missingTerms.statusCode).toBe(400);
    expect(missingTerms.json().error).toBe('TERMS_REQUIRED');

    // acceptedTermsAndConvivencia=false → 400 TERMS_REQUIRED
    const falseTerms = await app.inject({
      method: 'POST',
      url: '/v1/auth/google',
      remoteAddress: '198.51.100.25',
      payload: {
        idToken: 'valid-shape-token-0123456789',
        acceptedTermsAndConvivencia: false,
        isAdultConfirmed: true,
        policyVersion: '2026-04'
      }
    });
    expect(falseTerms.statusCode).toBe(400);
    expect(falseTerms.json().error).toBe('TERMS_REQUIRED');

    // Cuenta suspendida → 403 ACCOUNT_INACTIVE
    const suspended = await app.inject({
      method: 'POST',
      url: '/v1/auth/google',
      remoteAddress: '198.51.100.26',
      payload: {
        idToken: 'valid-shape-token-0123456789',
        acceptedTermsAndConvivencia: true,
        isAdultConfirmed: true,
        policyVersion: '2026-04'
      }
    });
    expect(suspended.statusCode).toBe(403);
    expect(suspended.json().error).toBe('ACCOUNT_INACTIVE');

    await app.close();
  });
});
