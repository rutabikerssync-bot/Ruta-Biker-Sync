import { describe, expect, it } from 'vitest';
import {
  OpsMetricsCollector,
  isExpectedError,
  isUnexpectedError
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
});
