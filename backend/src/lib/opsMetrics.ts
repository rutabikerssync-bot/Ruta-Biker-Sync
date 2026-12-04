/**
 * Módulo Ops — métricas reales de este proceso, únicamente en memoria.
 *
 * Implementación O(1) basada en buffers circulares de TypedArrays (cero GC por
 * petición, cero `Array.shift()` / `splice()`). Las muestras viven en el
 * proceso y se descartan al reiniciar. Cuando no hay muestras se devuelve
 * `null` en vez de inventar un percentil.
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

export function isExpectedError(statusCode: number): boolean {
  return statusCode === 401 || statusCode === 403 || statusCode === 404;
}

export function isUnexpectedError(statusCode: number): boolean {
  return statusCode >= 500 && statusCode <= 599;
}

/**
 * Buffer circular acotado respaldado por TypedArrays.
 * - `push` es estrictamente O(1) sin desplazamientos de memoria ni asignaciones.
 * - La expiración por ventana se evalúa en lectura (`snapshot`) y por sobrescritura circular.
 */
class SampleRingBuffer {
  readonly capacity: number;
  readonly timestamps: Float64Array;
  readonly durations: Float64Array;
  readonly statuses: Uint16Array;
  writeIdx = 0;
  size = 0;

  constructor(capacity: number) {
    this.capacity = capacity;
    this.timestamps = new Float64Array(capacity);
    this.durations = new Float64Array(capacity);
    this.statuses = new Uint16Array(capacity);
  }

  push(at: number, durationMs: number, statusCode: number): void {
    const idx = this.writeIdx;
    this.timestamps[idx] = at;
    this.durations[idx] = durationMs;
    this.statuses[idx] = statusCode;
    this.writeIdx = idx + 1 === this.capacity ? 0 : idx + 1;
    if (this.size < this.capacity) {
      this.size += 1;
    }
  }
}

interface RouteStat {
  total: number;
  expected: number;
  unexpected: number;
  samples: SampleRingBuffer;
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

function percentile(sorted: Float64Array, len: number, fraction: number): number | null {
  if (len === 0) return null;
  const index = Math.max(0, Math.min(len - 1, Math.ceil(fraction * len) - 1));
  return Math.round(sorted[index] * 100) / 100;
}

function ratePct(count: number, total: number): number | null {
  return total === 0 ? null : Math.round((count / total) * 10_000) / 100;
}

export class OpsMetricsCollector {
  private readonly samples = new SampleRingBuffer(MAX_SAMPLES);
  private readonly routes = new Map<string, RouteStat>();
  private readonly globalScratch = new Float64Array(MAX_SAMPLES);
  private readonly routeScratch = new Float64Array(MAX_ROUTE_SAMPLES);
  private total = 0;

  record(durationMs: number, statusCode: number, route = 'unknown', at = Date.now()): void {
    this.total += 1;
    this.samples.push(at, durationMs, statusCode);

    const key = this.routes.has(route) || this.routes.size < MAX_ROUTES ? route : 'other';
    let stat = this.routes.get(key);
    if (!stat) {
      stat = { total: 0, expected: 0, unexpected: 0, samples: new SampleRingBuffer(MAX_ROUTE_SAMPLES) };
      this.routes.set(key, stat);
    }
    stat.total += 1;
    if (isExpectedError(statusCode)) stat.expected += 1;
    if (isUnexpectedError(statusCode)) stat.unexpected += 1;
    stat.samples.push(at, durationMs, statusCode);
  }

  snapshot(uptimeSeconds = process.uptime()): OpsMetricsSnapshot {
    const now = Date.now();
    const cutoff = now - OPS_METRICS_WINDOW_MS;
    const minuteCutoff = now - 60_000;

    let inWindowCount = 0;
    let lastMinuteCount = 0;
    let expectedLastMinute = 0;
    let unexpectedLastMinute = 0;

    const gBuf = this.samples;
    const gLen = gBuf.size;
    const gTimes = gBuf.timestamps;
    const gDurs = gBuf.durations;
    const gStats = gBuf.statuses;
    const gScratch = this.globalScratch;

    for (let i = 0; i < gLen; i += 1) {
      const ts = gTimes[i];
      if (ts < cutoff) continue;
      gScratch[inWindowCount] = gDurs[i];
      inWindowCount += 1;
      if (ts >= minuteCutoff) {
        lastMinuteCount += 1;
        const code = gStats[i];
        if (isExpectedError(code)) expectedLastMinute += 1;
        else if (isUnexpectedError(code)) unexpectedLastMinute += 1;
      }
    }

    const sortedGlobal = gScratch.subarray(0, inWindowCount);
    sortedGlobal.sort();

    const byRoute: OpsRouteSnapshot[] = [];
    const rScratch = this.routeScratch;

    for (const [route, stat] of this.routes.entries()) {
      const rBuf = stat.samples;
      const rLen = rBuf.size;
      const rTimes = rBuf.timestamps;
      const rDurs = rBuf.durations;
      const rStats = rBuf.statuses;

      let rCount = 0;
      let expectedErrors = 0;
      let unexpectedErrors = 0;

      for (let i = 0; i < rLen; i += 1) {
        if (rTimes[i] < cutoff) continue;
        rScratch[rCount] = rDurs[i];
        rCount += 1;
        const code = rStats[i];
        if (isExpectedError(code)) expectedErrors += 1;
        else if (isUnexpectedError(code)) unexpectedErrors += 1;
      }

      if (rCount === 0) continue;

      const sortedRoute = rScratch.subarray(0, rCount);
      sortedRoute.sort();

      byRoute.push({
        route,
        requests: rCount,
        expectedErrors,
        unexpectedErrors,
        failed: unexpectedErrors,
        errorRatePct: ratePct(unexpectedErrors, rCount) ?? 0,
        p95: percentile(sortedRoute, rCount, 0.95)
      });
    }

    byRoute.sort(
      (a, b) =>
        b.unexpectedErrors - a.unexpectedErrors ||
        b.expectedErrors - a.expectedErrors ||
        b.requests - a.requests
    );
    if (byRoute.length > 10) {
      byRoute.length = 10;
    }

    return {
      generatedAt: new Date(now).toISOString(),
      uptimeSeconds: Math.round(uptimeSeconds),
      sampleWindowSeconds: OPS_METRICS_WINDOW_MS / 1000,
      requests: {
        total: this.total,
        lastMinute: lastMinuteCount,
        expectedErrorsLastMinute: expectedLastMinute,
        expectedErrorRatePctLastMinute: ratePct(expectedLastMinute, lastMinuteCount),
        unexpectedErrorsLastMinute: unexpectedLastMinute,
        unexpectedErrorRatePctLastMinute: ratePct(unexpectedLastMinute, lastMinuteCount),
        failedLastMinute: unexpectedLastMinute,
        errorRatePctLastMinute: ratePct(unexpectedLastMinute, lastMinuteCount)
      },
      latencyMs: {
        samples: inWindowCount,
        p95: percentile(sortedGlobal, inWindowCount, 0.95),
        p99: percentile(sortedGlobal, inWindowCount, 0.99)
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
