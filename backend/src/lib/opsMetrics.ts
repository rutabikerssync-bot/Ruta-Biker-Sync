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
import { extractDiagnosticUserIdFromToken } from './auth.js';

export const OPS_METRICS_WINDOW_MS = 5 * 60 * 1000;
const MAX_SAMPLES = 20_000;
const MAX_ROUTE_SAMPLES = 2_000;
const MAX_ROUTES = 200;
export const MAX_RECENT_ERRORS = 50;
const MAX_ERROR_ROUTE_LENGTH = 160;
const UNMATCHED_ROUTE_LABEL = '<unmatched>';
const UUID_V4_LOOSE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type OpsErrorCategory = 'expected' | 'unexpected' | 'client';
export type OpsErrorUserSource = 'token' | 'expired_token' | 'hint' | 'none';

export interface OpsErrorEvent {
  at: string;
  method: string;
  route: string;
  statusCode: number;
  category: OpsErrorCategory;
  errorCode: string | null;
  userId: string | null;
  /**
   * Origen de `userId` para diagnóstico:
   * - `token`: token Bearer con firma válida y vigente.
   * - `expired_token`: token Bearer con firma válida pero caducado (solo diagnóstico).
   * - `hint`: cabecera `x-user-id` NO verificada (spoofable, nunca usar para permisos).
   * - `none`: sin identidad disponible.
   */
  userSource: OpsErrorUserSource;
  clientIp: string | null;
  durationMs: number;
}

export function classifyErrorCategory(statusCode: number): OpsErrorCategory | null {
  if (statusCode < 400) return null;
  if (isExpectedError(statusCode)) return 'expected';
  if (isUnexpectedError(statusCode)) return 'unexpected';
  return 'client';
}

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
  private readonly recentErrors: (OpsErrorEvent | undefined)[] = new Array(MAX_RECENT_ERRORS);
  private recentErrWriteIdx = 0;
  private recentErrSize = 0;
  private total = 0;

  recordError(event: OpsErrorEvent): void {
    this.recentErrors[this.recentErrWriteIdx] = event;
    this.recentErrWriteIdx = (this.recentErrWriteIdx + 1) % MAX_RECENT_ERRORS;
    if (this.recentErrSize < MAX_RECENT_ERRORS) {
      this.recentErrSize += 1;
    }
  }

  getRecentErrors(opts: { category?: OpsErrorCategory; limit?: number } = {}): OpsErrorEvent[] {
    const max = Math.max(1, Math.min(MAX_RECENT_ERRORS, opts.limit ?? MAX_RECENT_ERRORS));
    const result: OpsErrorEvent[] = [];
    for (let i = 0; i < this.recentErrSize && result.length < max; i += 1) {
      const idx = (this.recentErrWriteIdx - 1 - i + MAX_RECENT_ERRORS) % MAX_RECENT_ERRORS;
      const item = this.recentErrors[idx];
      if (!item) continue;
      if (opts.category && item.category !== opts.category) continue;
      result.push(item);
    }
    return result;
  }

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

function extractErrorCodeFromPayload(payload: unknown): string | null {
  if (!payload) return null;
  let obj: unknown = payload;
  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (!trimmed.startsWith('{') || trimmed.length > 4096) return null;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (obj && typeof obj === 'object' && 'error' in obj) {
    const code = (obj as { error?: unknown }).error;
    if (typeof code === 'string' && code.trim()) {
      return code.trim().slice(0, 80);
    }
  }
  return null;
}

/**
 * Resuelve identidad SOLO para diagnóstico de errores (>=400).
 * NUNCA debe usarse para autenticar o autorizar peticiones.
 */
export function resolveDiagnosticUser(headers: FastifyRequest['headers']): {
  userId: string | null;
  userSource: OpsErrorUserSource;
} {
  const authHeader = headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const rawToken = authHeader.slice(7).trim();
    const diag = extractDiagnosticUserIdFromToken(rawToken);
    if (diag) {
      return {
        userId: diag.userId,
        userSource: diag.expired ? 'expired_token' : 'token'
      };
    }
  }
  const rawHint = headers['x-user-id'];
  const hint = Array.isArray(rawHint) ? rawHint[0] : rawHint;
  if (typeof hint === 'string' && UUID_V4_LOOSE_RE.test(hint.trim())) {
    return {
      userId: hint.trim(),
      userSource: 'hint'
    };
  }
  return { userId: null, userSource: 'none' };
}

/** Registra los hooks globales que alimentan el colector. Se llama desde buildApp. */
export function registerOpsMetrics(app: FastifyInstance): OpsMetricsCollector {
  const collector = new OpsMetricsCollector();
  const startedAt = new WeakMap<FastifyRequest, bigint>();
  const errorCodes = new WeakMap<FastifyRequest, string>();

  app.addHook('onRequest', async (req) => {
    startedAt.set(req, process.hrtime.bigint());
  });

  app.addHook('onSend', async (req, reply, payload) => {
    if (reply.statusCode >= 400) {
      const code = extractErrorCodeFromPayload(payload);
      if (code) errorCodes.set(req, code);
    }
    return payload;
  });

  app.addHook('onResponse', async (req, reply: FastifyReply) => {
    const begin = startedAt.get(req);
    startedAt.delete(req);
    const errorCode = errorCodes.get(req) ?? null;
    errorCodes.delete(req);
    if (begin === undefined) return;
    const durationMs = Math.round((Number(process.hrtime.bigint() - begin) / 1_000_000) * 100) / 100;
    const matchedRoute = req.routeOptions?.url;
    const metricRoute = matchedRoute ?? UNMATCHED_ROUTE_LABEL;
    collector.record(durationMs, reply.statusCode, metricRoute);

    const category = classifyErrorCategory(reply.statusCode);
    if (category) {
      const diagnosticRoute = (matchedRoute ?? req.url.split('?')[0] ?? 'unknown').slice(
        0,
        MAX_ERROR_ROUTE_LENGTH
      );
      const { userId, userSource } = resolveDiagnosticUser(req.headers);
      const event: OpsErrorEvent = {
        at: new Date().toISOString(),
        method: req.method,
        route: diagnosticRoute,
        statusCode: reply.statusCode,
        category,
        errorCode,
        userId,
        userSource,
        clientIp: req.ip ?? null,
        durationMs
      };
      collector.recordError(event);
      // Log estructurado a stdout para retención en Render (sin tokens ni secretos).
      req.log.warn({ opsError: event }, 'ops_http_error');
    }
  });

  return collector;
}
