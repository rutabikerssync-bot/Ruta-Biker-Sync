import { describe, expect, it } from 'vitest';
import { extractDiagnosticUserIdFromToken, issueSessionToken } from '../src/lib/auth.js';
import {
  MAX_RECENT_ERRORS,
  OpsMetricsCollector,
  classifyErrorCategory,
  isExpectedError,
  isUnexpectedError,
  resolveDiagnosticUser
} from '../src/lib/opsMetrics.js';

interface Entry {
  status: number;
  route?: string;
}

function record(collector: OpsMetricsCollector, entries: Entry[]): void {
  const now = Date.now();
  entries.forEach((entry, index) => {
    collector.record(
      10 + index,
      entry.status,
      entry.route ?? '/v1/ejemplo',
      now - (entries.length - index) * 1000
    );
  });
}

describe('Clasificación de errores en opsMetrics', () => {
  it('clasifica 401/403/404 como esperados y 500..599 como inesperados', () => {
    expect([401, 403, 404].every(isExpectedError)).toBe(true);
    expect([401, 403, 404].some(isUnexpectedError)).toBe(false);
    expect([500, 503, 599].every(isUnexpectedError)).toBe(true);
    expect([500, 503, 599].some(isExpectedError)).toBe(false);
    expect(isExpectedError(400)).toBe(false);
    expect(isUnexpectedError(404)).toBe(false);
  });

  it('separa esperados de inesperados y calcula el error rate solo con 5xx', () => {
    const collector = new OpsMetricsCollector();
    record(collector, [
      { status: 200 },
      { status: 401 },
      { status: 403 },
      { status: 404 },
      { status: 500 },
      { status: 503 },
      { status: 400 }
    ]);
    const { requests, byRoute } = collector.snapshot(60);

    expect(requests.lastMinute).toBe(7);
    expect(requests.expectedErrorsLastMinute).toBe(3);
    expect(requests.expectedErrorRatePctLastMinute).toBe(42.86);
    expect(requests.unexpectedErrorsLastMinute).toBe(2);
    expect(requests.unexpectedErrorRatePctLastMinute).toBe(28.57);
    expect(requests.errorRatePctLastMinute).toBe(28.57);
    expect(requests.failedLastMinute).toBe(2);

    expect(byRoute[0]).toMatchObject({
      route: '/v1/ejemplo',
      requests: 7,
      expectedErrors: 3,
      unexpectedErrors: 2,
      failed: 2,
      errorRatePct: 28.57
    });
  });

  it('muestra 0 % de errores inesperados en operación normal', () => {
    const collector = new OpsMetricsCollector();
    record(collector, [
      { status: 200 },
      { status: 401 },
      { status: 403 },
      { status: 404 }
    ]);
    const { requests, byRoute } = collector.snapshot(60);

    expect(requests.expectedErrorsLastMinute).toBe(3);
    expect(requests.expectedErrorRatePctLastMinute).toBe(75);
    expect(requests.unexpectedErrorsLastMinute).toBe(0);
    expect(requests.unexpectedErrorRatePctLastMinute).toBe(0);
    expect(requests.errorRatePctLastMinute).toBe(0);
    expect(byRoute[0]).toMatchObject({ expectedErrors: 3, unexpectedErrors: 0, errorRatePct: 0 });
  });

  it('no mezcla rutas con errores esperados y rutas con fallos reales', () => {
    const collector = new OpsMetricsCollector();
    record(collector, [
      { status: 403, route: '/v1/invitations' },
      { status: 404, route: '/v1/invitations' },
      { status: 503, route: '/v1/ops/metrics' }
    ]);
    const { byRoute } = collector.snapshot(60);

    expect(byRoute.find((route) => route.route === '/v1/invitations')).toMatchObject({
      expectedErrors: 2,
      unexpectedErrors: 0,
      failed: 0,
      errorRatePct: 0
    });
    expect(byRoute.find((route) => route.route === '/v1/ops/metrics')).toMatchObject({
      expectedErrors: 0,
      unexpectedErrors: 1,
      failed: 1,
      errorRatePct: 100
    });
  });

  it('mantiene un buffer circular acotado de últimos errores ordenado del más reciente al más antiguo', () => {
    const collector = new OpsMetricsCollector();
    for (let i = 0; i < MAX_RECENT_ERRORS + 10; i += 1) {
      const statusCode = i % 3 === 0 ? 500 : i % 3 === 1 ? 401 : 400;
      collector.recordError({
        at: new Date(1_700_000_000_000 + i * 1000).toISOString(),
        method: 'GET',
        route: `/v1/ruta-${i}`,
        statusCode,
        category: classifyErrorCategory(statusCode)!,
        errorCode: statusCode === 500 ? 'INTERNAL' : 'UNAUTHORIZED',
        userId: null,
        userSource: 'none',
        clientIp: '127.0.0.1',
        durationMs: 2.5
      });
    }

    const all = collector.getRecentErrors();
    expect(all).toHaveLength(MAX_RECENT_ERRORS);
    expect(all[0].route).toBe(`/v1/ruta-${MAX_RECENT_ERRORS + 9}`);
    expect(all[all.length - 1].route).toBe('/v1/ruta-10');

    const onlyUnexpected = collector.getRecentErrors({ category: 'unexpected' });
    expect(onlyUnexpected.length).toBeGreaterThan(0);
    expect(onlyUnexpected.every((ev) => ev.category === 'unexpected')).toBe(true);

    const limited = collector.getRecentErrors({ limit: 5 });
    expect(limited).toHaveLength(5);
  });

  it('extrae sub de tokens válidos o caducados solo si la firma HMAC verifica, y marca x-user-id como pista', () => {
    const uid = '11111111-1111-4111-8111-111111111111';
    const hintUid = '22222222-2222-4222-8222-222222222222';
    const nowSec = Math.floor(Date.now() / 1000);

    const active = issueSessionToken(uid, 'access', nowSec);
    expect(extractDiagnosticUserIdFromToken(active.token, nowSec)).toEqual({
      userId: uid,
      expired: false
    });
    expect(resolveDiagnosticUser({ authorization: `Bearer ${active.token}` })).toEqual({
      userId: uid,
      userSource: 'token'
    });

    const expired = issueSessionToken(uid, 'access', nowSec - 7200);
    expect(extractDiagnosticUserIdFromToken(expired.token, nowSec)).toEqual({
      userId: uid,
      expired: true
    });
    expect(resolveDiagnosticUser({ authorization: `Bearer ${expired.token}` })).toEqual({
      userId: uid,
      userSource: 'expired_token'
    });

    // Token con firma adulterada: jamás se confía en su `sub`.
    const [bodyB64] = active.token.split('.');
    const forgedToken = `${bodyB64}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`;
    expect(extractDiagnosticUserIdFromToken(forgedToken, nowSec)).toBeNull();
    expect(resolveDiagnosticUser({ authorization: `Bearer ${forgedToken}` })).toEqual({
      userId: null,
      userSource: 'none'
    });

    // Sin token válido, x-user-id solo entra como pista no verificada (`hint`).
    expect(resolveDiagnosticUser({ 'x-user-id': hintUid })).toEqual({
      userId: hintUid,
      userSource: 'hint'
    });
    expect(resolveDiagnosticUser({ 'x-user-id': 'no-es-uuid' })).toEqual({
      userId: null,
      userSource: 'none'
    });
  });
});
