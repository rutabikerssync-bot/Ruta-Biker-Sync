/**
 * Módulo Ops — métricas reales de este proceso, únicamente en memoria.
 *
 * No hay backend de series temporales: las muestras viven en el proceso y se
 * descartan al reiniciar. Cuando no hay muestras se devuelve `null` en vez de
 * inventar un percentile. La ventana corta evita que un pico antiguo domine
 * el panel durante horas.
 *
 * Clasificación de respuestas (ver docs/ops/README.md):
 * - esperadas: 401 UNAUTHORIZED, 403 FORBIDDEN, 404 NOT_FOUND. No son fallos
 *   del servicio: NO cuentan como error rate.
 * - inesperadas: 500..599. Son el único error rate real del panel.
 * - cualquier otro código 4xx (400, 409, 429, ...) no se cuenta en ninguno de
 *   los dos grupos; sigue visible en `requests.lastMinute` y en las rutas.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

export const OPS_METRICS_WINDOW_MS = 5 * 60 * 1000;
const MAX_SAMPLES = 20_000;
const MAX_ROUTE_SAMPLES = 2_000;
const MAX_ROUTES = 200;
const EXPECTED_ERROR_STATUSES = new Set([401, 403, 404]);

export function isExpectedError(statusCode: number): boolean {
  return EXPECTED_ERROR_STATUSES.has(statusCode);
}

export function isUnexpectedError(statusCode: number): boolean {
  return statusCode >= 500 && statusCode <= 599;
}

interface RequestSample {
  at: number;
  durationMs: number;
  statusCode: number;
}

interface RouteStat {
  total: number;
  expected: number;
  unexpected: number;
  samples: RequestSample[];
}

export interface OpsRouteSnapshot {
  route: string;
  requests: number;
  expectedErrors: number;
  unexpectedErrors: number;
  /** Alias de `unexpectedErrors` para compatibilidad con consumidores anteriores. */
  failed: number;
  /** Porcentaje de respuestas 5xx sobre las peticiones de la ruta. */
  errorRatePct: number;
  p95: number | null;
}

export interface OpsMetricsSnapshot {
  generatedAt: string;
  uptimeSeconds: number;
  sampleWindowSeconds: number;
  requests: {
    total: number;
    lastMinute: number;
    expectedErrorsLastMinute: number;
    expectedErrorRatePctLastMinute: number | null;
    unexpectedErrorsLastMinute: number;
    unexpectedErrorRatePctLastMinute: number | null;
    /** Alias de `unexpectedErrorsLastMinute` para compatibilidad. */
    failedLastMinute: number;
    /** Alias de `unexpectedErrorRatePctLastMinute`: error rate real (5xx). */
    errorRatePctLastMinute: number | null;
  };
  latencyMs: {
    samples: number;
    p95: number | null;
    p99: number | null;
  };
  byRoute: OpsRouteSnapshot[];
}

function percentile(sorted: number[], fraction: number): number | null {
  if (sorted.length === 0) return null;
  const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1));
  return Math.round(sorted[index] * 100) / 100;
}

function ratePct(count: number, total: number): number | null {
  return total === 0 ? null : Math.round((count / total) * 10_000) / 100;
}

function prune(samples: RequestSample[], at: number, max: number): void {
  const cutoff = at - OPS_METRICS_WINDOW_MS;
  while (samples.length > 0 && samples[0].at < cutoff) {
    samples.shift();
  }
  if (samples.length > max) {
    samples.splice(0, samples.length - max);
  }
}

export class OpsMetricsCollector {
  private readonly samples: RequestSample[] = [];
  private readonly routes = new Map<string, RouteStat>();
  private total = 0;

  record(durationMs: number, statusCode: number, route = 'unknown', at = Date.now()): void {
    this.total += 1;
    this.samples.push({ at, durationMs, statusCode });
    prune(this.samples, at, MAX_SAMPLES);

    const key = this.routes.has(route) || this.routes.size < MAX_ROUTES ? route : 'other';
    const stat = this.routes.get(key) ?? { total: 0, expected: 0, unexpected: 0, samples: [] };
    stat.total += 1;
    if (isExpectedError(statusCode)) stat.expected += 1;
    if (isUnexpectedError(statusCode)) stat.unexpected += 1;
    stat.samples.push({ at, durationMs, statusCode });
    prune(stat.samples, at, MAX_ROUTE_SAMPLES);
    this.routes.set(key, stat);
  }

  snapshot(uptimeSeconds = process.uptime()): OpsMetricsSnapshot {
    const now = Date.now();
    const cutoff = now - OPS_METRICS_WINDOW_MS;
    const inWindow = this.samples.filter((sample) => sample.at >= cutoff);
    const lastMinute = inWindow.filter((sample) => sample.at >= now - 60_000);
    const expectedLastMinute = lastMinute.filter((sample) => isExpectedError(sample.statusCode)).length;
    const unexpectedLastMinute = lastMinute.filter((sample) => isUnexpectedError(sample.statusCode)).length;
    const latencies = inWindow.map((sample) => sample.durationMs).sort((a, b) => a - b);

    const byRoute = [...this.routes.entries()]
      .map(([route, stat]) => {
        const routeSamples = stat.samples.filter((sample) => sample.at >= cutoff);
        const expectedErrors = routeSamples.filter((sample) => isExpectedError(sample.statusCode)).length;
        const unexpectedErrors = routeSamples.filter((sample) => isUnexpectedError(sample.statusCode)).length;
        const routeLatencies = routeSamples.map((sample) => sample.durationMs).sort((a, b) => a - b);
        return {
          route,
          requests: routeSamples.length,
          expectedErrors,
          unexpectedErrors,
          failed: unexpectedErrors,
          errorRatePct: ratePct(unexpectedErrors, routeSamples.length) ?? 0,
          p95: percentile(routeLatencies, 0.95)
        };
      })
      .filter((entry) => entry.requests > 0)
      .sort((a, b) =>
        b.unexpectedErrors - a.unexpectedErrors || b.expectedErrors - a.expectedErrors || b.requests - a.requests
      )
      .slice(0, 10);

    return {
      generatedAt: new Date(now).toISOString(),
      uptimeSeconds: Math.round(uptimeSeconds),
      sampleWindowSeconds: OPS_METRICS_WINDOW_MS / 1000,
      requests: {
        total: this.total,
        lastMinute: lastMinute.length,
        expectedErrorsLastMinute: expectedLastMinute,
        expectedErrorRatePctLastMinute: ratePct(expectedLastMinute, lastMinute.length),
        unexpectedErrorsLastMinute: unexpectedLastMinute,
        unexpectedErrorRatePctLastMinute: ratePct(unexpectedLastMinute, lastMinute.length),
        failedLastMinute: unexpectedLastMinute,
        errorRatePctLastMinute: ratePct(unexpectedLastMinute, lastMinute.length)
      },
      latencyMs: {
        samples: inWindow.length,
        p95: percentile(latencies, 0.95),
        p99: percentile(latencies, 0.99)
      },
      byRoute
    };
  }
}

/** Registra los hooks globales que alimentan el colector. Se llama desde buildApp. */
export function registerOpsMetrics(app: FastifyInstance): OpsMetricsCollector {
  const collector = new OpsMetricsCollector();
  const startedAt = new WeakMap<FastifyRequest, bigint>();

  app.addHook('onRequest', async (req) => {
    startedAt.set(req, process.hrtime.bigint());
  });

  app.addHook('onResponse', async (req, reply: FastifyReply) => {
    const begin = startedAt.get(req);
    startedAt.delete(req);
    if (begin === undefined) return;
    const durationMs = Number(process.hrtime.bigint() - begin) / 1_000_000;
    const route = req.routeOptions?.url ?? req.url.split('?')[0] ?? 'unknown';
    collector.record(durationMs, reply.statusCode, route);
  });

  return collector;
}
