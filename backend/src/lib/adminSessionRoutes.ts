import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { verifyAdminAccess } from './admin.js';
import {
  ADMIN_CSRF_HEADER_NAME,
  ADMIN_SESSION_COOKIE_NAME,
  AdminAuthLockoutTracker,
  buildAdminSessionCookieHeader,
  buildClearAdminSessionCookieHeader,
  extractAdminKeyFromRequest,
  issueAdminSession,
  parseCookieHeader,
  pruneExpiredRevokedJtis,
  type RevokedAdminSessionStore,
  verifyAdminSessionCookie,
  verifyCsrfTokenConstantTime
} from './adminAuth.js';

const AdminSessionBodySchema = z.object({
  apiKey: z.string().min(1).max(512).optional()
});

const MAX_REVOKED_SESSIONS = 1000;

export interface RegisterAdminSessionRoutesOptions {
  env: NodeJS.ProcessEnv;
  isProduction: boolean;
  tracker: AdminAuthLockoutTracker;
  revokedSessionJtis: RevokedAdminSessionStore;
}

/**
 * Emite y revoca sesiones administrativas mediante cookie `HttpOnly; SameSite=Strict`
 * + token CSRF (evita almacenar `ADMIN_API_KEY` en `localStorage`/`sessionStorage`).
 */
export function registerAdminSessionRoutes(
  app: FastifyInstance,
  { env, isProduction, tracker, revokedSessionJtis }: RegisterAdminSessionRoutesOptions
): void {
  app.post('/v1/admin/session', async (req, reply) => {
    const ip = req.ip || 'unknown';
    const now = Date.now();
    if (tracker.isLockedOut(ip, now)) {
      return reply.code(429).send({
        error: 'ADMIN_RATE_LIMITED',
        message: 'Demasiados intentos fallidos de acceso administrativo. Intenta de nuevo en 15 minutos.'
      });
    }

    const parsedBody = AdminSessionBodySchema.safeParse(req.body ?? {});
    if (!parsedBody.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', details: parsedBody.error.flatten() });
    }

    const candidateKey = extractAdminKeyFromRequest(req) ?? parsedBody.data.apiKey;
    if (!verifyAdminAccess(candidateKey, env.ADMIN_API_KEY)) {
      tracker.recordFailure(ip, now);
      return reply.code(401).send({
        error: 'UNAUTHORIZED_ADMIN',
        message: 'Clave de administración inválida o no proporcionada'
      });
    }

    tracker.reset(ip);
    const nowSec = Math.floor(now / 1000);
    pruneExpiredRevokedJtis(revokedSessionJtis, nowSec);
    const session = issueAdminSession(env.ADMIN_API_KEY!.trim(), nowSec);
    reply.header(
      'Set-Cookie',
      buildAdminSessionCookieHeader(session.cookieValue, session.maxAgeSeconds, isProduction)
    );
    reply.header('Cache-Control', 'no-store');
    return reply.code(200).send({
      authenticated: true,
      csrfToken: session.csrfToken,
      expiresAt: session.expiresAtIso
    });
  });

  app.delete('/v1/admin/session', async (req, reply) => {
    const fetchSite = req.headers['sec-fetch-site'];
    if (typeof fetchSite === 'string' && fetchSite.toLowerCase() === 'cross-site') {
      return reply.code(403).send({
        error: 'CROSS_SITE_LOGOUT_FORBIDDEN',
        message: 'No se permite cerrar la sesión administrativa desde un origen externo'
      });
    }

    const cookies = parseCookieHeader(req.headers.cookie);
    const cookieVal = cookies[ADMIN_SESSION_COOKIE_NAME];
    if (cookieVal) {
      const verified = verifyAdminSessionCookie(cookieVal, env.ADMIN_API_KEY);
      if (verified) {
        const providedCsrf = req.headers[ADMIN_CSRF_HEADER_NAME];
        const isSameOriginFetch = typeof fetchSite === 'string' && fetchSite.toLowerCase() === 'same-origin';
        const hasValidCsrf =
          providedCsrf !== undefined && verifyCsrfTokenConstantTime(providedCsrf, verified.csrf);
        const csrfRequiredAndMissing = providedCsrf === undefined && !isSameOriginFetch;
        if (csrfRequiredAndMissing || (providedCsrf !== undefined && !hasValidCsrf)) {
          return reply.code(403).send({
            error: 'INVALID_CSRF_TOKEN',
            message: 'Token CSRF inválido o ausente para cerrar la sesión administrativa'
          });
        }
        pruneExpiredRevokedJtis(revokedSessionJtis, Math.floor(Date.now() / 1000));
        if (revokedSessionJtis.size >= MAX_REVOKED_SESSIONS) {
          const oldest = revokedSessionJtis.keys().next().value;
          if (oldest !== undefined) revokedSessionJtis.delete(oldest);
        }
        revokedSessionJtis.set(verified.jti, verified.exp);
      }
    }
    reply.header('Set-Cookie', buildClearAdminSessionCookieHeader(isProduction));
    reply.header('Cache-Control', 'no-store');
    return reply.code(200).send({ authenticated: false });
  });
}
