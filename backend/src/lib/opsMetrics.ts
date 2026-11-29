/**
 * Módulo Ops — métricas reales de este proceso, únicamente en memoria.
 *
 * No hay backend de series temporales: las muestras viven en el proceso y se
 * descartan al reiniciar. Cuando no hay muestras se devuelve `null` en vez de
 * inventar un percentile. La ventana corta evita que un pico antiguo domine
 * el panel durante horas.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

export const OPS_METRICS_WINDOW_MS = 5 * 60 * 1000;
const MAX_SAMPLES = 20_000;

interface RequestSample {
  at: number;
  durationMs: number;
  failed: boolean;
}

export interface OpsMetricsSnapshot {
  generatedAt: string;
  uptimeSeconds: number;
  sampleWindowSeconds: number;
  requests: {
    total: number;
    lastMinute: number;
    failedLastMinute: number;
    errorRatePctLastMinute: number | null;
  };
  latencyMs: {
    samples: number;
    p95: number | null;
    p99: number | null;
  };
}

function percentile(sorted: number[], fraction: number): number | null {
  if (sorted.length === 0) return null;
  const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1));
  return Math.round(sorted[index] * 100) / 100;
}

export class OpsMetricsCollector {
  private readonly samples: RequestSample[] = [];
  private total = 0;

  record(durationMs: number, failed: boolean, at = Date.now()): void {
    this.total += 1;
    this.samples.push({ at, durationMs, failed });

    const cutoff = at - OPS_METRICS_WINDOW_MS;
    while (this.samples.length > 0 && this.samples[0].at < cutoff) {
      this.samples.shift();
    }
    if (this.samples.length > MAX_SAMPLES) {
      this.samples.splice(0, this.samples.length - MAX_SAMPLES);
    }
  }

  snapshot(uptimeSeconds = process.uptime()): OpsMetricsSnapshot {
    const now = Date.now();
    const cutoff = now - OPS_METRICS_WINDOW_MS;
    const inWindow = this.samples.filter((sample) => sample.at >= cutoff);
    const lastMinute = inWindow.filter((sample) => sample.at >= now - 60_000);
    const failedLastMinute = lastMinute.filter((sample) => sample.failed).length;
    const latencies = inWindow.map((sample) => sample.durationMs).sort((a, b) => a - b);

    return {
      generatedAt: new Date(now).toISOString(),
      uptimeSeconds: Math.round(uptimeSeconds),
      sampleWindowSeconds: OPS_METRICS_WINDOW_MS / 1000,
      requests: {
        total: this.total,
        lastMinute: lastMinute.length,
        failedLastMinute,
        errorRatePctLastMinute:
          lastMinute.length === 0 ? null : Math.round((failedLastMinute / lastMinute.length) * 10_000) / 100
      },
      latencyMs: {
        samples: inWindow.length,
        p95: percentile(latencies, 0.95),
        p99: percentile(latencies, 0.99)
      }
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
    collector.record(durationMs, reply.statusCode >= 400);
  });

  return collector;
}
