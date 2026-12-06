import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { verifyAdminAccess } from './admin.js';

export const ADMIN_SESSION_COOKIE_NAME = 'rbs_admin_session';
export const ADMIN_CSRF_HEADER_NAME = 'x-csrf-token';
export const ADMIN_SESSION_TTL_SECONDS = 30 * 60; // 30 minutos
const ADMIN_AUTH_MAX_FAILURES = 5;
const ADMIN_AUTH_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOCKOUT_ENTRIES = 10_000;

export type RevokedAdminSessionStore = Map<string, number>;

/**
 * Purga perezosa de `jti` expirados (`exp <= nowSec`) sin depender de reloj global.
 */
export function pruneExpiredRevokedJtis(
  revokedSessionJtis: RevokedAdminSessionStore,
  nowSec: number
): void {
  for (const [jti, exp] of revokedSessionJtis.entries()) {
    if (exp <= nowSec) {
      revokedSessionJtis.delete(jti);
    }
  }
}

interface AdminSessionPayload {
  v: 1;
  csrf: string;
  iat: number;
  exp: number;
  jti: string;
}

export class AdminAuthLockoutTracker {
  private readonly attempts = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly maxFailures: number = ADMIN_AUTH_MAX_FAILURES,
    private readonly windowMs: number = ADMIN_AUTH_WINDOW_MS,
    private readonly maxEntries: number = MAX_LOCKOUT_ENTRIES
  ) {}

  get size(): number {
    return this.attempts.size;
  }

  private evictIfNeeded(now: number): void {
    if (this.attempts.size < this.maxEntries) return;
    for (const [ip, rec] of this.attempts.entries()) {
      if (now >= rec.resetAt) {
        this.attempts.delete(ip);
      }
    }
    while (this.attempts.size >= this.maxEntries) {
      const oldest = this.attempts.keys().next().value;
      if (oldest === undefined) break;
      this.attempts.delete(oldest);
    }
  }

  isLockedOut(ip: string, now: number = Date.now()): boolean {
    const rec = this.attempts.get(ip);
    if (!rec) return false;
    if (now >= rec.resetAt) {
      this.attempts.delete(ip);
      return false;
    }
    return rec.count >= this.maxFailures;
  }

  recordFailure(ip: string, now: number = Date.now()): number {
    const rec = this.attempts.get(ip);
    if (!rec || now >= rec.resetAt) {
      this.evictIfNeeded(now);
      this.attempts.set(ip, { count: 1, resetAt: now + this.windowMs });
      return 1;
    }
    rec.count += 1;
    return rec.count;
  }

  reset(ip: string): void {
    this.attempts.delete(ip);
  }
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (name && val) {
      try {
        out[name] = decodeURIComponent(val);
      } catch {
        out[name] = val;
      }
    }
  }
  return out;
}

function deriveAdminSessionSecret(adminApiKey: string): Buffer {
  return createHash('sha256').update(`rbs-admin-session-v1:${adminApiKey}`, 'utf8').digest();
}

export function issueAdminSession(
  adminApiKey: string,
  nowSec: number = Math.floor(Date.now() / 1000)
): { cookieValue: string; csrfToken: string; expiresAtIso: string; maxAgeSeconds: number } {
  const csrfToken = randomBytes(24).toString('base64url');
  const payload: AdminSessionPayload = {
    v: 1,
    csrf: csrfToken,
    iat: nowSec,
    exp: nowSec + ADMIN_SESSION_TTL_SECONDS,
    jti: randomBytes(16).toString('hex')
  };
  const bodyB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = createHmac('sha256', deriveAdminSessionSecret(adminApiKey))
    .update(bodyB64)
    .digest('base64url');
  return {
    cookieValue: `${bodyB64}.${sigB64}`,
    csrfToken,
    expiresAtIso: new Date(payload.exp * 1000).toISOString(),
    maxAgeSeconds: ADMIN_SESSION_TTL_SECONDS
  };
}

export function verifyAdminSessionCookie(
  cookieValue: string | undefined,
  adminApiKey: string | undefined,
  nowSec: number = Math.floor(Date.now() / 1000)
): AdminSessionPayload | null {
  const expectedKey = adminApiKey?.trim();
  if (!expectedKey || !cookieValue) return null;

  const parts = cookieValue.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [bodyB64, sigB64] = parts;

  let actualSig: Buffer;
  try {
    actualSig = Buffer.from(sigB64, 'base64url');
  } catch {
    return null;
  }
  const expectedSig = createHmac('sha256', deriveAdminSessionSecret(expectedKey))
    .update(bodyB64)
    .digest();
  if (actualSig.length !== expectedSig.length || !timingSafeEqual(actualSig, expectedSig)) {
    return null;
  }

  let payload: AdminSessionPayload;
  try {
    payload = JSON.parse(Buffer.from(bodyB64, 'base64url').toString('utf8')) as AdminSessionPayload;
  } catch {
    return null;
  }

  if (
    !payload ||
    payload.v !== 1 ||
    typeof payload.csrf !== 'string' ||
    !payload.csrf ||
    typeof payload.exp !== 'number' ||
    !Number.isFinite(payload.exp) ||
    payload.exp <= nowSec
  ) {
    return null;
  }

  return payload;
}

export function extractAdminKeyFromRequest(req: FastifyRequest): string | undefined {
  const fromHeader = req.headers['x-admin-key'];
  if (typeof fromHeader === 'string' && fromHeader.length > 0) return fromHeader;
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    return auth.slice(7);
  }
  return undefined;
}

export function buildAdminSessionCookieHeader(
  cookieValue: string,
  maxAgeSeconds: number,
  isProduction: boolean
): string {
  const parts = [
    `${ADMIN_SESSION_COOKIE_NAME}=${encodeURIComponent(cookieValue)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSeconds}`
  ];
  if (isProduction) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function buildClearAdminSessionCookieHeader(isProduction: boolean): string {
  const parts = [
    `${ADMIN_SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0'
  ];
  if (isProduction) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function verifyCsrfTokenConstantTime(
  provided: unknown,
  expected: string
): boolean {
  if (typeof provided !== 'string' || !provided || !expected) return false;
  const providedBuf = Buffer.from(provided, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  return providedBuf.length === expectedBuf.length && timingSafeEqual(providedBuf, expectedBuf);
}

function isMutatingMethod(method: string): boolean {
  return method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
}

export interface CreateAdminAuthGuardOptions {
  env: NodeJS.ProcessEnv;
  tracker: AdminAuthLockoutTracker;
  unauthorizedErrorCode: 'UNAUTHORIZED_ADMIN' | 'UNAUTHORIZED_OPS';
  revokedSessionJtis: RevokedAdminSessionStore;
}

/**
 * Guardia unificada para `/v1/admin/*` y `/v1/ops/*`:
 * - Misma protección contra fuerza bruta por IP con límite acotado y TTL.
 * - Rechaza autenticación dual ambigua (cookie + `x-admin-key`/`Authorization: Bearer`) con 400.
 * - Misma verificación en tiempo constante para `x-admin-key` / `Authorization: Bearer` (con aviso de deprecación en éxito).
 * - Acepta cookie `HttpOnly; SameSite=Strict` emitida por `POST /v1/admin/session`
 *   (exigiendo `x-csrf-token` en peticiones mutantes autenticadas por cookie).
 */
export function createAdminAuthGuard({
  env,
  tracker,
  unauthorizedErrorCode,
  revokedSessionJtis
}: CreateAdminAuthGuardOptions) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const ip = req.ip || 'unknown';
    const now = Date.now();
    const nowSec = Math.floor(now / 1000);

    if (tracker.isLockedOut(ip, now)) {
      reply.code(429).send({
        error: 'ADMIN_RATE_LIMITED',
        message: 'Demasiados intentos fallidos de acceso administrativo. Intenta de nuevo en 15 minutos.'
      });
      return;
    }

    const headerKey = extractAdminKeyFromRequest(req);
    const cookies = parseCookieHeader(req.headers.cookie);
    const sessionCookie = cookies[ADMIN_SESSION_COOKIE_NAME];

    // 1. Rechazar autenticación dual ambigua (cookie + cabecera) antes de autenticar
    if (headerKey !== undefined && sessionCookie) {
      reply.code(400).send({
        error: 'AMBIGUOUS_ADMIN_AUTH',
        message: 'No envíes cookie de sesión y cabecera x-admin-key/Authorization al mismo tiempo.'
      });
      return;
    }

    // 2. Verificar clave explícita por cabecera (legacy API / CLI / tests existentes)
    if (headerKey !== undefined) {
      if (verifyAdminAccess(headerKey, env.ADMIN_API_KEY)) {
        tracker.reset(ip);
        console.warn(
          `[admin.auth] DEPRECATED: autenticación administrativa por cabecera en ${req.method} ${(req.url || '/').split('?', 1)[0]}; migra a cookie HttpOnly (POST /v1/admin/session).`
        );
        return;
      }
      tracker.recordFailure(ip, now);
      reply.code(401).send({
        error: unauthorizedErrorCode,
        message: 'Clave de administración inválida o no proporcionada'
      });
      return;
    }

    // 3. Verificar cookie de sesión administrativa HttpOnly
    if (sessionCookie) {
      pruneExpiredRevokedJtis(revokedSessionJtis, nowSec);
      const session = verifyAdminSessionCookie(sessionCookie, env.ADMIN_API_KEY, nowSec);
      if (session && !revokedSessionJtis.has(session.jti)) {
        if (isMutatingMethod(req.method)) {
          const providedCsrf = req.headers[ADMIN_CSRF_HEADER_NAME];
          const csrfOk = verifyCsrfTokenConstantTime(providedCsrf, session.csrf);
          if (!csrfOk) {
            reply.code(403).send({
              error: 'INVALID_CSRF_TOKEN',
              message: 'Token CSRF inválido o ausente para la sesión administrativa'
            });
            return;
          }
        }
        tracker.reset(ip);
        return;
      }
    }

    tracker.recordFailure(ip, now);
    reply.code(401).send({
      error: unauthorizedErrorCode,
      message: 'Clave de administración inválida o no proporcionada'
    });
  };
}
