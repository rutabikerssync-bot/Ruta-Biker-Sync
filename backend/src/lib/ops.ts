/**
 * Módulo Ops — centro de mando de operaciones (/v1/ops/*).
 *
 * Aísla la nueva funcionalidad del panel /admin existente: no reutiliza ni
 * modifica sus rutas. Todas las rutas se protegen con ADMIN_API_KEY y todos
 * los datos que muestra son observados (BD real, métricas del proceso real).
 */

import fs from 'node:fs';
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { DbExecutor } from '../db/pool.js';
import { logAdminAction, verifyAdminAccess } from './admin.js';
import { isValidUuid } from './clubAccessGuards.js';
import { parseListLimit } from './pagination.js';
import { containsObjectionableContent } from './ugcFilter.js';
import {
  MAX_RECENT_ERRORS,
  OpsMetricsCollector,
  type OpsErrorCategory,
  type OpsMetricsSnapshot,
  type OpsRouteSnapshot
} from './opsMetrics.js';

const PENDING_REPORT_STATES = ['open', 'reviewing', 'escalated'] as const;
const DEFAULT_POOL_MAX = 20; // debe coincidir con `max` por defecto en src/db/pool.ts
const SLA_HOURS = 24;

const ResolveReportSchema = z.object({
  action: z.enum(['approve', 'reject', 'block_user']),
  notes: z.string().max(2000).optional()
});

const BlockUserSchema = z.object({
  userId: z.string().uuid(),
  reason: z.string().min(5).max(500),
  reportId: z.string().uuid().optional()
});

const UnblockUserSchema = z.object({
  userId: z.string().uuid(),
  notes: z.string().max(500).optional()
});

/** Marca una rodada pública que necesita revisión humana cuando su texto es objetable. */
export function annotatePublicRide(row: Record<string, unknown>) {
  const title = typeof row.title === 'string' ? row.title : null;
  const description = typeof row.description === 'string' ? row.description : null;
  const titleFlagged = containsObjectionableContent(title);
  const descriptionFlagged = containsObjectionableContent(description);
  return {
    id: row.id,
    slug: row.slug,
    clubId: row.club_id,
    clubName: row.club_name,
    title: row.title,
    description: row.description,
    startsAt: row.starts_at,
    status: row.status,
    createdAt: row.created_at,
    requiresReview: titleFlagged || descriptionFlagged,
    matchedFields: [titleFlagged ? 'title' : null, descriptionFlagged ? 'description' : null].filter(Boolean)
  };
}

interface PoolInfo {
  status: 'ok';
  total: number;
  active: number;
  idle: number;
  idleInTransaction: number;
  maxConnections: number;
  configuredMax: number;
  withinLimit: boolean;
}

function asNumber(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function resolveVersion(env: NodeJS.ProcessEnv): string {
  if (env.APP_VERSION?.trim()) return env.APP_VERSION.trim();
  const candidates = [
    new URL('../../package.json', import.meta.url), // src/lib -> backend/package.json
    new URL('../package.json', import.meta.url) // dist/lib -> dist/package.json
  ];
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as { version?: string };
      if (parsed.version) return parsed.version;
    } catch {
      // Package no legible: se usa la versión declarada en el entorno.
    }
  }
  return 'unknown';
}

async function pingDatabase(db: DbExecutor): Promise<boolean> {
  try {
    await db.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

async function readPoolInfo(db: DbExecutor, env: NodeJS.ProcessEnv): Promise<PoolInfo | null> {
  try {
    const res = await db.query(
      `SELECT
         count(*)::int AS total,
         count(*) FILTER (WHERE state = 'active')::int AS active,
         count(*) FILTER (WHERE state = 'idle')::int AS idle,
         count(*) FILTER (WHERE state = 'idle in transaction')::int AS idle_in_transaction,
         current_setting('max_connections')::int AS max_connections
       FROM pg_stat_activity
       WHERE datname = current_database()`
    );
    const row = res.rows[0] as Record<string, unknown> | undefined;
    if (!row) return null;
    const configuredMax = Math.max(
      1,
      Math.trunc(asNumber(env.OPS_POOL_MAX ?? env.PG_POOL_MAX, DEFAULT_POOL_MAX))
    );
    const total = asNumber(row.total);
    return {
      status: 'ok',
      total,
      active: asNumber(row.active),
      idle: asNumber(row.idle),
      idleInTransaction: asNumber(row.idle_in_transaction),
      maxConnections: asNumber(row.max_connections),
      configuredMax,
      withinLimit: total <= configuredMax
    };
  } catch {
    // Un mock o una BD sin permisos para pg_stat_activity no debe tumbar health.
    return null;
  }
}

function redisState(env: NodeJS.ProcessEnv): Record<string, unknown> {
  if (!env.REDIS_URL?.trim()) {
    return { configured: false, status: 'not_applicable', note: 'Este servicio no usa Redis.' };
  }
  return {
    configured: true,
    status: 'unknown',
    note: 'REDIS_URL está configurada pero no existe una sonda Redis instrumentada en este servicio.'
  };
}

export interface OpsAlertsSnapshot {
  generatedAt: string;
  sos: {
    active: number;
    resolvedLast24h: number;
    cancelledLast24h: number;
    avgResolutionMinutesLast24h: number | null;
  };
  rateLimit: {
    windowMinutes: 60;
    eventsLastHour: number;
    byScope: Array<{ scope: string; events: number; distinctIps: number }>;
    topIps: Array<{ ip: string; events: number }>;
  };
  ugcSla: {
    slaHours: 24;
    pendingCount: number;
    oldestPendingHours: number | null;
    resolvedLast30d: number;
    withinSla: number;
    compliancePct: number | null;
    avgResolutionHoursLast30d: number | null;
  };
  support: {
    criticalOpen: number;
    unansweredOver24h: number;
    oldestUnansweredHours: number | null;
  };
  routes: OpsRouteSnapshot[];
}

async function readSosSignals(db: DbExecutor): Promise<OpsAlertsSnapshot['sos']> {
  const res = await db.query(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'active')::int AS active,
       COUNT(*) FILTER (WHERE status = 'resolved' AND created_at >= now() - interval '24 hours')::int AS resolved_24h,
       COUNT(*) FILTER (WHERE status = 'cancelled' AND created_at >= now() - interval '24 hours')::int AS cancelled_24h,
       ROUND(AVG(EXTRACT(EPOCH FROM (resolved_at - created_at))/60) FILTER (
         WHERE resolved_at IS NOT NULL
           AND status IN ('resolved', 'cancelled')
           AND created_at >= now() - interval '24 hours'
       )::numeric, 1) AS avg_minutes
     FROM sos_events`
  );
  const row = (res.rows[0] ?? {}) as Record<string, unknown>;
  return {
    active: asNumber(row.active),
    resolvedLast24h: asNumber(row.resolved_24h),
    cancelledLast24h: asNumber(row.cancelled_24h),
    avgResolutionMinutesLast24h: row.avg_minutes == null ? null : asNumber(row.avg_minutes)
  };
}

async function readRateLimitSignals(db: DbExecutor): Promise<OpsAlertsSnapshot['rateLimit']> {
  const [byScope, topIps] = await Promise.all([
    db.query(
      `SELECT scope, COUNT(*)::int AS events, COUNT(DISTINCT ip)::int AS distinct_ips
       FROM rate_limit_events
       WHERE created_at >= now() - interval '1 hour'
       GROUP BY scope
       ORDER BY events DESC`
    ),
    db.query(
      `SELECT ip, COUNT(*)::int AS events
       FROM rate_limit_events
       WHERE created_at >= now() - interval '1 hour'
       GROUP BY ip
       ORDER BY events DESC
       LIMIT 5`
    )
  ]);
  return {
    windowMinutes: 60,
    eventsLastHour: byScope.rows.reduce((sum, row) => sum + asNumber((row as Record<string, unknown>).events), 0),
    byScope: byScope.rows.map((row) => {
      const item = row as Record<string, unknown>;
      return {
        scope: String(item.scope ?? 'unknown'),
        events: asNumber(item.events),
        distinctIps: asNumber(item.distinct_ips)
      };
    }),
    topIps: topIps.rows.map((row) => {
      const item = row as Record<string, unknown>;
      return { ip: String(item.ip ?? 'unknown'), events: asNumber(item.events) };
    })
  };
}

async function readUgcSlaSignals(db: DbExecutor): Promise<OpsAlertsSnapshot['ugcSla']> {
  const [resolved, pending] = await Promise.all([
    db.query(
      `WITH resolved AS (
         SELECT r.id, r.created_at, MIN(a.created_at) AS resolved_at
         FROM moderation_reports r
         JOIN admin_audit_logs a
           ON a.target_type = 'moderation_report'
          AND a.target_id = r.id::text
          AND a.action LIKE 'UGC_REPORT_%'
         GROUP BY r.id, r.created_at
       )
       SELECT
         COUNT(*)::int AS resolved_30d,
         COUNT(*) FILTER (WHERE resolved_at <= created_at + interval '24 hours')::int AS within_sla,
         ROUND(AVG(EXTRACT(EPOCH FROM (resolved_at - created_at))/3600)::numeric, 2) AS avg_hours
       FROM resolved
       WHERE created_at >= now() - interval '30 days'`
    ),
    db.query(
      `SELECT
         COUNT(*)::int AS pending,
         ROUND(MAX(EXTRACT(EPOCH FROM (now() - created_at))/3600)::numeric, 2) AS oldest_hours
       FROM moderation_reports
       WHERE state IN ('open', 'reviewing', 'escalated')`
    )
  ]);
  const resolvedRow = (resolved.rows[0] ?? {}) as Record<string, unknown>;
  const pendingRow = (pending.rows[0] ?? {}) as Record<string, unknown>;
  const resolvedCount = asNumber(resolvedRow.resolved_30d);
  const withinSla = asNumber(resolvedRow.within_sla);
  return {
    slaHours: SLA_HOURS,
    pendingCount: asNumber(pendingRow.pending),
    oldestPendingHours: pendingRow.oldest_hours == null ? null : asNumber(pendingRow.oldest_hours),
    resolvedLast30d: resolvedCount,
    withinSla,
    compliancePct: resolvedCount === 0 ? null : Math.round((withinSla / resolvedCount) * 10_000) / 100,
    avgResolutionHoursLast30d: resolvedRow.avg_hours == null ? null : asNumber(resolvedRow.avg_hours)
  };
}

async function readSupportSignals(db: DbExecutor): Promise<OpsAlertsSnapshot['support']> {
  const res = await db.query(
    `SELECT
       COUNT(*) FILTER (
         WHERE t.status IN ('open', 'in_progress', 'waiting_user') AND t.priority = 'critical'
       )::int AS critical_open,
       COUNT(*) FILTER (
         WHERE t.status IN ('open', 'in_progress', 'waiting_user')
           AND t.created_at < now() - interval '24 hours'
           AND NOT EXISTS (
             SELECT 1 FROM support_ticket_messages m
             WHERE m.ticket_id = t.id AND m.is_admin = true
           )
       )::int AS unanswered_over_24h,
       ROUND(MAX(EXTRACT(EPOCH FROM (now() - t.created_at))/3600) FILTER (
         WHERE t.status IN ('open', 'in_progress', 'waiting_user')
           AND NOT EXISTS (
             SELECT 1 FROM support_ticket_messages m
             WHERE m.ticket_id = t.id AND m.is_admin = true
           )
       )::numeric, 2) AS oldest_hours
     FROM support_tickets t`
  );
  const row = (res.rows[0] ?? {}) as Record<string, unknown>;
  return {
    criticalOpen: asNumber(row.critical_open),
    unansweredOver24h: asNumber(row.unanswered_over_24h),
    oldestUnansweredHours: row.oldest_hours == null ? null : asNumber(row.oldest_hours)
  };
}

const OPS_READONLY_TOKEN_MIN_LENGTH = 32;
const FORBIDDEN_OPS_TOKEN_EXACT = new Set([
  'admin',
  'test',
  'dev',
  'changeme',
  'password',
  'secret',
  'default',
  'example',
  '123456',
  'qwerty'
]);
const FORBIDDEN_OPS_TOKEN_SUBSTRINGS = [
  'rbs-dev',
  'rbs_dev',
  'changeme',
  'dev-ops',
  'reemplaza_esto',
  'test-ops'
];

/**
 * En producción (`NODE_ENV === 'production'` y fuera de `VITEST`), si `OPS_READONLY_TOKEN`
 * está configurado exige al menos 32 caracteres, ausencia de placeholders conocidos y que no
 * reutilice `ADMIN_API_KEY`. Si está ausente/vacío se permite arrancar (fail-closed: Bearer -> 401).
 */
export function validateProductionOpsReadonlyTokenConfig(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV !== 'production' || Boolean(env.VITEST)) {
    return;
  }

  const trimmed = env.OPS_READONLY_TOKEN?.trim() ?? '';
  if (!trimmed) {
    return;
  }

  const lower = trimmed.toLowerCase();
  if (
    FORBIDDEN_OPS_TOKEN_EXACT.has(lower) ||
    FORBIDDEN_OPS_TOKEN_SUBSTRINGS.some((sub) => lower.includes(sub))
  ) {
    throw new Error(
      'FATAL_OPS_READONLY_TOKEN_CONFIG: OPS_READONLY_TOKEN contiene un valor de desarrollo o placeholder prohibido en producción.'
    );
  }

  if (trimmed.length < OPS_READONLY_TOKEN_MIN_LENGTH) {
    throw new Error(
      'FATAL_OPS_READONLY_TOKEN_CONFIG: OPS_READONLY_TOKEN debe tener al menos 32 caracteres en producción.'
    );
  }

  const adminKey = env.ADMIN_API_KEY?.trim() ?? '';
  if (adminKey && trimmed === adminKey) {
    throw new Error(
      'FATAL_OPS_READONLY_TOKEN_CONFIG: OPS_READONLY_TOKEN no puede reutilizar ADMIN_API_KEY.'
    );
  }
}

function parseBearerToken(req: FastifyRequest): string | undefined {
  const authorization = req.headers.authorization;
  if (typeof authorization !== 'string') return undefined;
  const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim());
  return match?.[1];
}

function safeEqualSecret(candidate: string, expected: string): boolean {
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function parseAdminKey(req: FastifyRequest): string | undefined {
  const fromHeader = req.headers['x-admin-key'] as string | undefined;
  if (fromHeader) return fromHeader;
  const authorization = req.headers.authorization;
  return authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined;
}

export interface RegisterOpsRoutesOptions {
  db: DbExecutor;
  env: NodeJS.ProcessEnv;
  metrics: OpsMetricsCollector;
  requireOpsAuth?: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

async function fetchPendingUgcReports(db: DbExecutor, limit: number) {
  const res = await db.query(
    `SELECT r.id, r.reporter, r.reported, r.group_id, r.ride_id, r.reason, r.state, r.resolution,
            r.created_at,
            u1.display_name AS reporter_name,
            u2.display_name AS reported_name,
            g.name AS group_name,
            EXTRACT(EPOCH FROM (now() - r.created_at)) / 3600.0 AS age_hours
     FROM moderation_reports r
     JOIN users u1 ON r.reporter = u1.id
     JOIN users u2 ON r.reported = u2.id
     JOIN groups g ON r.group_id = g.id
     WHERE r.state = ANY($1::text[])
     ORDER BY r.created_at ASC
     LIMIT $2`,
    [PENDING_REPORT_STATES, limit]
  );
  const reports = res.rows.map((row) => {
    const ageHours = Math.round(asNumber(row.age_hours) * 100) / 100;
    return {
      id: row.id,
      reporter: row.reporter,
      reporterName: row.reporter_name,
      reported: row.reported,
      reportedName: row.reported_name,
      groupId: row.group_id,
      groupName: row.group_name,
      rideId: row.ride_id,
      reason: row.reason,
      state: row.state,
      createdAt: row.created_at,
      ageHours,
      overdue: ageHours > SLA_HOURS
    };
  });
  return {
    reports,
    returned: reports.length,
    overdueCount: reports.filter((report) => report.overdue).length,
    slaHours: SLA_HOURS
  };
}

async function fetchBlockedUsers(db: DbExecutor, limit: number) {
  const res = await db.query(
    `SELECT u.id, u.display_name, u.email, u.status,
            a.admin_email AS blocked_by,
            a.details->>'reason' AS reason,
            a.created_at AS blocked_at
     FROM users u
     LEFT JOIN LATERAL (
       SELECT admin_email, details, created_at
       FROM admin_audit_logs
       WHERE action = 'UGC_USER_BLOCKED' AND target_id = u.id::text
       ORDER BY created_at DESC
       LIMIT 1
     ) a ON true
     WHERE u.status = 'suspended'
     ORDER BY u.display_name NULLS LAST
     LIMIT $1`,
    [limit]
  );
  return { blocked: res.rows, returned: res.rows.length };
}

async function fetchPublicRidesForOps(db: DbExecutor, limit: number) {
  const res = await db.query(
    `SELECT id, slug, club_id, club_name, title, description, starts_at, status, created_at
     FROM public_ride_listings
     WHERE is_public = true
     ORDER BY created_at DESC
     LIMIT $1`,
    [limit]
  );
  const rides = res.rows.map((row) => annotatePublicRide(row));
  return {
    rides,
    returned: rides.length,
    requiresReviewCount: rides.filter((ride) => ride.requiresReview).length
  };
}

export function registerOpsRoutes(
  app: FastifyInstance,
  { db, env, metrics, requireOpsAuth: injectedRequireOpsAuth }: RegisterOpsRoutesOptions
): void {
  const requireOpsAuth =
    injectedRequireOpsAuth ??
    (async (req: FastifyRequest, reply: FastifyReply) => {
      if (!verifyAdminAccess(parseAdminKey(req), env.ADMIN_API_KEY)) {
        return reply.code(401).send({
          error: 'UNAUTHORIZED_OPS',
          message: 'Clave de administración inválida o no proporcionada'
        });
      }
    });

  // Bloque 10A (Issue #15): en las 5 rutas GET de monitoreo, Authorization: Bearer
  // SOLO acepta OPS_READONLY_TOKEN (fail-closed; nunca ADMIN_API_KEY). Sin Bearer,
  // delega en requireOpsAuth (cookie de sesión admin o x-admin-key hasta 10C).
  const requireOpsMonitoringAuth = async (req: FastifyRequest, reply: FastifyReply) => {
    const bearer = parseBearerToken(req);
    if (bearer !== undefined) {
      const cookieHeader = req.headers.cookie;
      if (typeof cookieHeader === 'string' && cookieHeader.includes('rbs_admin_session=')) {
        await requireOpsAuth(req, reply);
        return;
      }
      const configured = env.OPS_READONLY_TOKEN?.trim() ?? '';
      if (!configured || !safeEqualSecret(bearer, configured)) {
        reply.code(401).send({ error: 'UNAUTHORIZED_OPS_TOKEN' });
        return;
      }
      return;
    }
    await requireOpsAuth(req, reply);
  };

  // ---------------------------------------------------------------------------
  // Snapshot consolidado (6 paneles en 1 petición) con soporte ETag / 304.
  // ---------------------------------------------------------------------------
  app.get('/v1/ops/snapshot', { preHandler: requireOpsMonitoringAuth }, async (req, reply) => {
    const limit = parseListLimit((req.query as { limit?: unknown } | undefined)?.limit);
    const [dbOk, pool, sos, rateLimit, ugcSla, support, ugcReports, ugcBlocked, publicRides] =
      await Promise.all([
        pingDatabase(db),
        readPoolInfo(db, env),
        readSosSignals(db),
        readRateLimitSignals(db),
        readUgcSlaSignals(db),
        readSupportSignals(db),
        fetchPendingUgcReports(db, limit),
        fetchBlockedUsers(db, limit),
        fetchPublicRidesForOps(db, limit)
      ]);

    const healthy = dbOk && pool?.withinLimit !== false;
    const metricsSnapshot = metrics.snapshot();
    const generatedAt = new Date().toISOString();

    const health = {
      status: healthy ? 'ok' : 'degraded',
      version: resolveVersion(env),
      uptimeSeconds: Math.round(process.uptime()),
      generatedAt,
      checks: {
        db: dbOk ? 'ok' : 'error',
        pool: pool ?? { status: 'unknown', note: 'pg_stat_activity no disponible' },
        redis: redisState(env)
      }
    };
    const metricsPayload = {
      ...metricsSnapshot,
      connections: pool ?? { status: 'unknown' }
    };
    const alerts: OpsAlertsSnapshot = {
      generatedAt,
      sos,
      rateLimit,
      ugcSla,
      support,
      routes: metricsSnapshot.byRoute
    };

    // ETag estable sobre el estado operacional (excluye timestamps volátiles y el autoconteo de /snapshot)
    const etagBasis = JSON.stringify({
      healthStatus: health.status,
      db: health.checks.db,
      unexpectedErrors: metricsSnapshot.requests.unexpectedErrorsLastMinute,
      expectedErrors: metricsSnapshot.requests.expectedErrorsLastMinute,
      sos,
      rateLimit,
      ugcSla,
      support,
      ugcReportsIds: ugcReports.reports.map((r) => `${r.id}:${r.state}`),
      ugcBlockedIds: ugcBlocked.blocked.map((b) => String(b.id)),
      publicRidesIds: publicRides.rides.map((r) => `${r.id}:${r.status}:${r.requiresReview}`)
    });
    const etag = `"ops-${createHash('sha256').update(etagBasis).digest('hex').slice(0, 20)}"`;

    reply.header('Cache-Control', 'no-cache');
    reply.header('ETag', etag);

    const ifNoneMatch = req.headers['if-none-match'];
    if (typeof ifNoneMatch === 'string' && ifNoneMatch.trim() === etag) {
      return reply.code(304).send();
    }

    return reply.code(200).send({
      generatedAt,
      health,
      metrics: metricsPayload,
      alerts,
      ugcReports,
      ugcBlocked,
      publicRides
    });
  });

  // ---------------------------------------------------------------------------
  // Salud extendida: 200 cuando todo está bien, 503 cuando falla la BD o el pool.
  // ---------------------------------------------------------------------------
  app.get('/v1/ops/health', { preHandler: requireOpsMonitoringAuth }, async (_req, reply) => {
    const [dbOk, pool] = await Promise.all([pingDatabase(db), readPoolInfo(db, env)]);
    const healthy = dbOk && pool?.withinLimit !== false;
    reply.header('Cache-Control', 'no-store');
    return reply.code(healthy ? 200 : 503).send({
      status: healthy ? 'ok' : 'degraded',
      version: resolveVersion(env),
      uptimeSeconds: Math.round(process.uptime()),
      generatedAt: new Date().toISOString(),
      checks: {
        db: dbOk ? 'ok' : 'error',
        pool: pool ?? { status: 'unknown', note: 'pg_stat_activity no disponible' },
        redis: redisState(env)
      }
    });
  });

  // ---------------------------------------------------------------------------
  // Métricas en vivo del proceso + conexiones PG observadas.
  // ---------------------------------------------------------------------------
  app.get('/v1/ops/metrics', { preHandler: requireOpsMonitoringAuth }, async (_req, reply) => {
    const [snapshot, pool] = await Promise.all([
      Promise.resolve(metrics.snapshot()),
      readPoolInfo(db, env)
    ]);
    reply.header('Cache-Control', 'no-store');
    return reply.send({ ...snapshot, connections: pool ?? { status: 'unknown' } } as OpsMetricsSnapshot & {
      connections: PoolInfo | { status: 'unknown' };
    });
  });

  // ---------------------------------------------------------------------------
  // Señales de riesgo: SOS, abuso de rate-limit, SLA UGC, soporte y rutas.
  // ---------------------------------------------------------------------------
  app.get('/v1/ops/alerts', { preHandler: requireOpsMonitoringAuth }, async (_req, reply) => {
    const [sos, rateLimit, ugcSla, support, snapshot] = await Promise.all([
      readSosSignals(db),
      readRateLimitSignals(db),
      readUgcSlaSignals(db),
      readSupportSignals(db),
      Promise.resolve(metrics.snapshot())
    ]);
    reply.header('Cache-Control', 'no-store');
    return reply.send({
      generatedAt: new Date().toISOString(),
      sos,
      rateLimit,
      ugcSla,
      support,
      routes: snapshot.byRoute
    } satisfies OpsAlertsSnapshot);
  });

  // ---------------------------------------------------------------------------
  // Últimos eventos de error (4xx / 5xx) en memoria, enriquecidos con piloto.
  // ---------------------------------------------------------------------------
  app.get('/v1/ops/errors/recent', { preHandler: requireOpsMonitoringAuth }, async (req, reply) => {
    const query = (req.query as { category?: unknown; limit?: unknown } | undefined) ?? {};
    const rawCat = typeof query.category === 'string' ? query.category.trim() : '';
    const category: OpsErrorCategory | undefined =
      rawCat === 'expected' || rawCat === 'unexpected' || rawCat === 'client' ? rawCat : undefined;
    const rawLimit = Number(query.limit);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(MAX_RECENT_ERRORS, Math.floor(rawLimit))
      : MAX_RECENT_ERRORS;

    const events = metrics.getRecentErrors({ category, limit });
    const uniqueUserIds = Array.from(
      new Set(events.map((e) => e.userId).filter((id): id is string => Boolean(id)))
    );

    const userMap = new Map<string, { displayName: string | null; email: string | null }>();
    if (uniqueUserIds.length > 0) {
      try {
        const res = await db.query(
          `SELECT id, display_name, email FROM users WHERE id = ANY($1::uuid[])`,
          [uniqueUserIds]
        );
        for (const row of res.rows) {
          userMap.set(String(row.id), {
            displayName: typeof row.display_name === 'string' ? row.display_name : null,
            email: typeof row.email === 'string' ? row.email : null
          });
        }
      } catch {
        // Si la BD no está disponible, devolvemos igual los eventos en memoria sin romper el diagnóstico.
      }
    }

    reply.header('Cache-Control', 'no-store');
    return reply.send({
      generatedAt: new Date().toISOString(),
      capacity: MAX_RECENT_ERRORS,
      note: 'Buffer circular en memoria de este proceso (se reinicia al redeployar). También se registra en stdout para retención en Render.',
      errors: events.map((ev) => {
        const user = ev.userId ? userMap.get(ev.userId) : undefined;
        return {
          ...ev,
          userDisplayName: user?.displayName ?? null,
          userEmail: user?.email ?? null
        };
      })
    });
  });

  // ---------------------------------------------------------------------------
  // Moderación UGC (Google Play): reportes pendientes y resolución.
  // ---------------------------------------------------------------------------
  app.get('/v1/ops/ugc/reports', { preHandler: requireOpsAuth }, async (req, reply) => {
    const limit = parseListLimit((req.query as { limit?: unknown } | undefined)?.limit);
    const data = await fetchPendingUgcReports(db, limit);
    reply.header('Cache-Control', 'no-store');
    return reply.send(data);
  });

  app.post('/v1/ops/ugc/reports/:id/resolve', { preHandler: requireOpsAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) {
      return reply.code(400).send({ error: 'INVALID_REPORT_ID' });
    }
    const parsed = ResolveReportSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    }
    const { action, notes } = parsed.data;

    const reportRes = await db.query(
      `SELECT id, reported, state FROM moderation_reports WHERE id = $1`,
      [id]
    );
    const report = reportRes.rows[0] as { id: string; reported: string; state: string } | undefined;
    if (!report) return reply.code(404).send({ error: 'REPORT_NOT_FOUND' });
    if (!PENDING_REPORT_STATES.includes(report.state as (typeof PENDING_REPORT_STATES)[number])) {
      return reply.code(409).send({ error: 'REPORT_ALREADY_RESOLVED', state: report.state });
    }

    const nextState = action === 'approve' ? 'dismissed' : 'actioned';
    const resolution = action === 'approve' ? null : action === 'reject' ? 'ride_removed' : 'platform_suspended';
    const updatedRes = await db.query<{ id: string }>(
      `UPDATE moderation_reports
       SET state = $1, resolution = $2
       WHERE id = $3 AND state = ANY($4::text[])
       RETURNING id`,
      [nextState, resolution, id, PENDING_REPORT_STATES]
    );
    if (updatedRes.rows.length === 0) {
      return reply.code(409).send({ error: 'REPORT_ALREADY_RESOLVED' });
    }

    if (action === 'block_user') {
      await db.query(`UPDATE users SET status = 'suspended' WHERE id = $1`, [report.reported]);
      await logAdminAction(db, {
        adminEmail: 'ops@rutabikersync.com',
        action: 'UGC_USER_BLOCKED',
        targetType: 'user',
        targetId: report.reported,
        details: { reason: `Reporte UGC ${id}`, reportId: id, notes: notes ?? null }
      });
    }

    await logAdminAction(db, {
      adminEmail: 'ops@rutabikersync.com',
      action: `UGC_REPORT_${action.toUpperCase()}`,
      targetType: 'moderation_report',
      targetId: id,
      details: { resolution, notes: notes ?? null, reported: report.reported }
    });

    return reply.send({
      success: true,
      reportId: id,
      action,
      state: nextState,
      resolution,
      blockedUserId: action === 'block_user' ? report.reported : null
    });
  });

  // ---------------------------------------------------------------------------
  // Bloqueo de usuarios por UGC. `users.status='suspended'` es la fuente de
  // verdad; la razón y el auditor quedan en admin_audit_logs.
  // ---------------------------------------------------------------------------
  app.get('/v1/ops/ugc/blocked', { preHandler: requireOpsAuth }, async (req, reply) => {
    const limit = parseListLimit((req.query as { limit?: unknown } | undefined)?.limit);
    const data = await fetchBlockedUsers(db, limit);
    reply.header('Cache-Control', 'no-store');
    return reply.send(data);
  });

  app.post('/v1/ops/ugc/block', { preHandler: requireOpsAuth }, async (req, reply) => {
    const parsed = BlockUserSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    }
    const { userId, reason, reportId } = parsed.data;
    const userRes = await db.query(`SELECT id, status FROM users WHERE id = $1`, [userId]);
    const user = userRes.rows[0] as { id: string; status: string } | undefined;
    if (!user) return reply.code(404).send({ error: 'USER_NOT_FOUND' });

    const alreadyBlocked = user.status === 'suspended';
    if (!alreadyBlocked) {
      await db.query(`UPDATE users SET status = 'suspended' WHERE id = $1`, [userId]);
    }
    await logAdminAction(db, {
      adminEmail: 'ops@rutabikersync.com',
      action: 'UGC_USER_BLOCKED',
      targetType: 'user',
      targetId: userId,
      details: { reason, reportId: reportId ?? null, alreadyBlocked }
    });
    return reply.send({ success: true, userId, blocked: true, alreadyBlocked });
  });

  app.post('/v1/ops/ugc/unblock', { preHandler: requireOpsAuth }, async (req, reply) => {
    const parsed = UnblockUserSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    }
    const { userId, notes } = parsed.data;
    const userRes = await db.query(`SELECT id, status FROM users WHERE id = $1`, [userId]);
    const user = userRes.rows[0] as { id: string; status: string } | undefined;
    if (!user) return reply.code(404).send({ error: 'USER_NOT_FOUND' });

    if (user.status !== 'active') {
      await db.query(`UPDATE users SET status = 'active' WHERE id = $1`, [userId]);
    }
    await logAdminAction(db, {
      adminEmail: 'ops@rutabikersync.com',
      action: 'UGC_USER_UNBLOCKED',
      targetType: 'user',
      targetId: userId,
      details: { notes: notes ?? null, previousStatus: user.status }
    });
    return reply.send({ success: true, userId, blocked: false });
  });

  // ---------------------------------------------------------------------------
  // Rodadas públicas para revisión manual: la proyección pública ya existente
  // evita leer club_routes con RLS y no expone GPS, correos ni teléfonos.
  // ---------------------------------------------------------------------------
  app.get('/v1/ops/rides/public', { preHandler: requireOpsAuth }, async (req, reply) => {
    const limit = parseListLimit((req.query as { limit?: unknown } | undefined)?.limit);
    const data = await fetchPublicRidesForOps(db, limit);
    reply.header('Cache-Control', 'no-store');
    return reply.send(data);
  });
}
