/**
 * Módulo Ops — centro de mando de operaciones (/v1/ops/*).
 *
 * Aísla la nueva funcionalidad del panel /admin existente: no reutiliza ni
 * modifica sus rutas. Todas las rutas se protegen con ADMIN_API_KEY y todos
 * los datos que muestra son observados (BD real, métricas del proceso real).
 */

import fs from 'node:fs';
import { z } from 'zod';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { DbExecutor } from '../db/pool.js';
import { logAdminAction, verifyAdminAccess } from './admin.js';
import { parseListLimit } from './pagination.js';
import { containsObjectionableContent } from './ugcFilter.js';
import { OpsMetricsCollector, type OpsMetricsSnapshot } from './opsMetrics.js';

const PENDING_REPORT_STATES = ['open', 'reviewing', 'escalated'] as const;
const DEFAULT_POOL_MAX = 50; // debe coincidir con `max` en src/db/pool.ts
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
export function annotatePublicRide(row: Record<string, any>) {
  const titleFlagged = containsObjectionableContent(row.title);
  const descriptionFlagged = containsObjectionableContent(row.description);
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
    const configuredMax = Math.max(1, Math.trunc(asNumber(env.OPS_POOL_MAX, DEFAULT_POOL_MAX)));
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
}

export function registerOpsRoutes(
  app: FastifyInstance,
  { db, env, metrics }: RegisterOpsRoutesOptions
): void {
  const requireOpsAuth = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!verifyAdminAccess(parseAdminKey(req), env.ADMIN_API_KEY)) {
      return reply.code(401).send({
        error: 'UNAUTHORIZED_OPS',
        message: 'Clave de administración inválida o no proporcionada'
      });
    }
  };

  // ---------------------------------------------------------------------------
  // Salud extendida: 200 cuando todo está bien, 503 cuando falla la BD o el pool.
  // ---------------------------------------------------------------------------
  app.get('/v1/ops/health', { preHandler: requireOpsAuth }, async (_req, reply) => {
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
  app.get('/v1/ops/metrics', { preHandler: requireOpsAuth }, async (_req, reply) => {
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
  // Moderación UGC (Google Play): reportes pendientes y resolución.
  // ---------------------------------------------------------------------------
  app.get('/v1/ops/ugc/reports', { preHandler: requireOpsAuth }, async (req, reply) => {
    const limit = parseListLimit((req.query as { limit?: unknown } | undefined)?.limit);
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
    reply.header('Cache-Control', 'no-store');
    return reply.send({
      reports,
      returned: reports.length,
      overdueCount: reports.filter((report) => report.overdue).length,
      slaHours: SLA_HOURS
    });
  });

  app.post('/v1/ops/ugc/reports/:id/resolve', { preHandler: requireOpsAuth }, async (req, reply) => {
    const parsed = ResolveReportSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    }
    const { id } = req.params as { id: string };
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
    await db.query(
      `UPDATE moderation_reports SET state = $1, resolution = $2 WHERE id = $3`,
      [nextState, resolution, id]
    );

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
    reply.header('Cache-Control', 'no-store');
    return reply.send({ blocked: res.rows, returned: res.rows.length });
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
    const res = await db.query(
      `SELECT id, slug, club_id, club_name, title, description, starts_at, status, created_at
       FROM public_ride_listings
       WHERE is_public = true
       ORDER BY created_at DESC
       LIMIT $1`,
      [limit]
    );
    const rides = res.rows.map((row) => annotatePublicRide(row));
    reply.header('Cache-Control', 'no-store');
    return reply.send({
      rides,
      returned: rides.length,
      requiresReviewCount: rides.filter((ride) => ride.requiresReview).length
    });
  });
}
