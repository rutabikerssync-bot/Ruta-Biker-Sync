import type { FastifyInstance } from 'fastify';
import { ADMIN_SESSION_COOKIE_NAME } from '../../src/lib/adminAuth.js';

export interface AdminCookieSession {
  cookie: string;
  csrfToken: string;
  headers: (extra?: Record<string, string>) => Record<string, string>;
}

/**
 * Autentica como administrador usando el flujo oficial POST /v1/admin/session
 * y devuelve cookie HttpOnly + x-csrf-token listos para usar en app.inject().
 */
export async function loginAdminAsCookie(
  app: FastifyInstance,
  apiKey: string,
  remoteAddress?: string,
  extraLoginHeaders?: Record<string, string>
): Promise<AdminCookieSession> {
  const res = await app.inject({
    method: 'POST',
    url: '/v1/admin/session',
    ...(remoteAddress ? { remoteAddress } : {}),
    ...(extraLoginHeaders ? { headers: extraLoginHeaders } : {}),
    payload: { apiKey }
  });
  if (res.statusCode !== 200) {
    throw new Error(
      `loginAdminAsCookie falló con status ${res.statusCode}: ${res.body}`
    );
  }
  const setCookie = res.headers['set-cookie'];
  const rawList = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const sessionCookiePair = rawList
    .map((entry) => entry.split(';')[0]?.trim() ?? '')
    .find((pair) => pair.startsWith(`${ADMIN_SESSION_COOKIE_NAME}=`));
  if (!sessionCookiePair) {
    throw new Error('loginAdminAsCookie: no se recibió cookie rbs_admin_session');
  }
  const body = res.json() as { csrfToken?: string };
  const csrfToken = body.csrfToken ?? '';
  return {
    cookie: sessionCookiePair,
    csrfToken,
    headers: (extra: Record<string, string> = {}) => ({
      cookie: sessionCookiePair,
      ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}),
      ...extra
    })
  };
}
