import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { DbExecutor } from '../db/pool.js';
import { redactBackendLogLine } from './debugLogs.js';
import { pilotKeyFingerprint, type PilotConfig } from './pilotAccess.js';

const PublicSupportReportSchema = z.object({
  subject: z.string().trim().min(3).max(150),
  message: z.string().trim().min(10).max(4000),
  contactEmail: z.string().trim().email().max(160).optional(),
  appVersion: z.string().trim().max(40).optional(),
  deviceInfo: z.string().trim().max(160).optional(),
  website: z.string().max(200).optional()
});

const DeviceTelemetrySchema = z.object({
  deviceModel: z.string().max(80).optional(),
  deviceBrand: z.string().max(80).optional(),
  androidVersion: z.string().max(40).optional(),
  appVersion: z.string().max(40).optional(),
  gitCommit: z.string().max(64).optional(),
  gitDirty: z.boolean().optional(),
  batteryPct: z.number().int().min(0).max(100).optional(),
  isCharging: z.boolean().optional(),
  peerCount: z.number().int().min(0).max(1000).optional(),
  meshState: z.string().max(40).optional(),
  kind: z.enum(['heartbeat', 'error', 'log_tail']).default('heartbeat'),
  severity: z.enum(['debug', 'info', 'warning', 'error', 'fatal']).default('info'),
  message: z.string().max(4000).optional(),
  stack: z.string().max(12000).optional(),
  logsTail: z.string().max(16000).optional()
});

const PILOT_EVENTS_RETENTION_DAYS = 7;
const PILOT_CLEANUP_EVERY_N_WRITES = 50;
const MAX_PUBLIC_SUPPORT_PER_HOUR = 5;

export interface RegisterPilotTelemetryRoutesOptions {
  db: DbExecutor;
  env: NodeJS.ProcessEnv;
  pilot: PilotConfig;
  requireAdminAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  getClientIp: (req: FastifyRequest) => string;
  publicSupportRateLimitMaxPerHour?: number;
}

function redactMultiline(input: string | undefined): string | null {
  if (!input) return null;
  return input
    .split(/\r?\n/)
    .map((line) => redactBackendLogLine(line))
    .join('\n');
}

function formatPublicReportBody(data: z.infer<typeof PublicSupportReportSchema>): string {
  const metaParts: string[] = [];
  if (data.contactEmail) metaParts.push(`contactEmail=${data.contactEmail}`);
  if (data.appVersion) metaParts.push(`appVersion=${data.appVersion}`);
  if (data.deviceInfo) metaParts.push(`deviceInfo=${data.deviceInfo}`);
  return metaParts.length > 0 ? `[${metaParts.join(' | ')}]\n\n${data.message}` : data.message;
}

async function checkPublicSupportRateLimit(
  db: DbExecutor,
  ip: string,
  maxPerHour: number,
  reply: FastifyReply
): Promise<boolean> {
  const res = await db.query<{ count: number }>(
    `SELECT COUNT(*)::int AS count
     FROM rate_limit_events
     WHERE scope = 'public_support_report'
       AND ip = $1
       AND created_at > now() - interval '1 hour'`,
    [ip]
  );
  if (Number(res.rows[0]?.count ?? 0) >= maxPerHour) {
    reply.header('Retry-After', '3600').code(429).send({
      error: 'TOO_MANY_SUPPORT_REPORT_ATTEMPTS',
      message: `Demasiados reportes públicos enviados desde esta IP (máximo ${maxPerHour} por hora)`,
      retryAfter: 3600
    });
    return true;
  }
  await db.query(
    `INSERT INTO rate_limit_events (scope, ip, user_id) VALUES ('public_support_report', $1, NULL)`,
    [ip]
  );
  return false;
}

export function registerPilotTelemetryRoutes(
  app: FastifyInstance,
  {
    db,
    env,
    pilot,
    requireAdminAuth,
    getClientIp,
    publicSupportRateLimitMaxPerHour = MAX_PUBLIC_SUPPORT_PER_HOUR
  }: RegisterPilotTelemetryRoutesOptions
): void {
  let writesSinceCleanup = 0;

  // -------------------------------------------------------------------------
  // 1. Reporte público de soporte (/soporte): sin filtrar tokens de auth,
  //    con rate-limit por IP, validación Zod y campo honeypot anti-bot.
  // -------------------------------------------------------------------------
  app.post('/v1/public/support/report', async (req, reply) => {
    const parsed = PublicSupportReportSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    }

    // Honeypot: si un bot llena `website`, aceptamos silenciosamente sin persistir.
    if (parsed.data.website && parsed.data.website.trim().length > 0) {
      return reply.code(202).send({
        success: true,
        status: 'received',
        message: 'Reporte de soporte recibido correctamente.'
      });
    }

    const ip = getClientIp(req);
    if (await checkPublicSupportRateLimit(db, ip, publicSupportRateLimitMaxPerHour, reply)) {
      return;
    }

    const bodyText = formatPublicReportBody(parsed.data);
    const insertRes = await db.query<{ id: string; status: string }>(
      `INSERT INTO support_reports (user_id, subject, message, screenshot_blob, status)
       VALUES (NULL, $1, $2, NULL, 'open')
       RETURNING id, status`,
      [parsed.data.subject, bodyText]
    );
    const report = insertRes.rows[0];
    return reply.code(201).send({
      success: true,
      reportId: report.id,
      status: report.status,
      message: 'Reporte de soporte recibido correctamente. Nuestro equipo lo revisará a la brevedad.'
    });
  });

  // -------------------------------------------------------------------------
  // 2. Telemetría de dispositivos del piloto (requiere modo piloto activo)
  // -------------------------------------------------------------------------
  app.post('/v1/support/device-telemetry', async (req, reply) => {
    if (!pilot.enabled) {
      return reply.code(403).send({
        error: 'PILOT_MODE_DISABLED',
        message: 'La telemetría de piloto está desactivada en este entorno'
      });
    }

    const parsed = DeviceTelemetrySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    }

    const rawKey = req.headers['x-rbs-pilot-key'];
    const keyFp = pilotKeyFingerprint(typeof rawKey === 'string' ? rawKey : null);
    const pilotBuild = (env.RBS_PILOT_BUILD ?? 'pilot-default').slice(0, 64);
    const data = parsed.data;
    const message = redactMultiline(data.message);
    const stack = redactMultiline(data.stack);
    const logsTail = redactMultiline(data.logsTail);
    const isError = data.kind === 'error' || data.severity === 'error' || data.severity === 'fatal';

    await db.query(
      `INSERT INTO pilot_devices (
         pilot_key_fp, pilot_build, device_model, device_brand, android_version,
         app_version, git_commit, git_dirty, battery_pct, is_charging,
         peer_count, mesh_state, last_error, last_error_stack, first_seen_at, last_seen_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now(), now())
       ON CONFLICT (pilot_key_fp) DO UPDATE SET
         pilot_build = EXCLUDED.pilot_build,
         device_model = COALESCE(EXCLUDED.device_model, pilot_devices.device_model),
         device_brand = COALESCE(EXCLUDED.device_brand, pilot_devices.device_brand),
         android_version = COALESCE(EXCLUDED.android_version, pilot_devices.android_version),
         app_version = COALESCE(EXCLUDED.app_version, pilot_devices.app_version),
         git_commit = COALESCE(EXCLUDED.git_commit, pilot_devices.git_commit),
         git_dirty = EXCLUDED.git_dirty,
         battery_pct = COALESCE(EXCLUDED.battery_pct, pilot_devices.battery_pct),
         is_charging = COALESCE(EXCLUDED.is_charging, pilot_devices.is_charging),
         peer_count = COALESCE(EXCLUDED.peer_count, pilot_devices.peer_count),
         mesh_state = COALESCE(EXCLUDED.mesh_state, pilot_devices.mesh_state),
         last_error = CASE WHEN EXCLUDED.last_error IS NOT NULL
                           THEN EXCLUDED.last_error ELSE pilot_devices.last_error END,
         last_error_stack = CASE WHEN EXCLUDED.last_error_stack IS NOT NULL
                           THEN EXCLUDED.last_error_stack ELSE pilot_devices.last_error_stack END,
         last_seen_at = now()`,
      [
        keyFp,
        pilotBuild,
        data.deviceModel ?? null,
        data.deviceBrand ?? null,
        data.androidVersion ?? null,
        data.appVersion ?? null,
        data.gitCommit ?? null,
        data.gitDirty ?? false,
        data.batteryPct ?? null,
        data.isCharging ?? null,
        data.peerCount ?? null,
        data.meshState ?? null,
        isError ? message : null,
        isError ? stack : null
      ]
    );

    await db.query(
      `INSERT INTO pilot_device_events (id, pilot_key_fp, kind, severity, message, stack, logs_tail)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [randomUUID(), keyFp, data.kind, data.severity, message, stack, logsTail]
    );

    writesSinceCleanup += 1;
    if (writesSinceCleanup >= PILOT_CLEANUP_EVERY_N_WRITES) {
      writesSinceCleanup = 0;
      await db
        .query(
          `DELETE FROM pilot_device_events
           WHERE created_at < now() - ($1 || ' days')::interval`,
          [String(PILOT_EVENTS_RETENTION_DAYS)]
        )
        .catch(() => undefined);
    }

    return reply.code(201).send({ ok: true, pilotKeyFp: keyFp });
  });

  // -------------------------------------------------------------------------
  // 3. Vista ligera de estado del piloto (rechaza si modo piloto está apagado)
  // -------------------------------------------------------------------------
  app.get('/v1/support/devices/light', async (_req, reply) => {
    if (!pilot.enabled) {
      return reply.code(403).send({
        error: 'PILOT_MODE_DISABLED',
        message: 'La telemetría de piloto está desactivada en este entorno'
      });
    }

    const res = await db.query<{
      pilot_key_fp: string;
      pilot_build: string;
      device_model: string | null;
      device_brand: string | null;
      battery_pct: number | null;
      is_charging: boolean | null;
      peer_count: number | null;
      mesh_state: string | null;
      last_seen_at: string;
      last_error: string | null;
    }>(
      `SELECT pilot_key_fp, pilot_build, device_model, device_brand, battery_pct, is_charging,
              peer_count, mesh_state, last_seen_at, last_error
       FROM pilot_devices
       ORDER BY last_seen_at DESC
       LIMIT 50`
    );
    const devices = res.rows.map(({ last_error, ...safe }) => ({
      ...safe,
      last_error_short: typeof last_error === 'string' ? last_error.slice(0, 160) : null
    }));
    return { devices, generatedAt: new Date().toISOString() };
  });

  // -------------------------------------------------------------------------
  // 4. Listado administrativo de dispositivos (columnas explícitas: sin stack ni logs_tail)
  // -------------------------------------------------------------------------
  app.get('/v1/support/devices', { preHandler: requireAdminAuth }, async (req) => {
    const q = req.query as { build?: string; limit?: string };
    const limit = Math.min(200, Math.max(1, Number(q.limit ?? 50) || 50));
    const deviceColumns = `pilot_key_fp, pilot_build, device_model, device_brand, android_version,
      app_version, git_commit, git_dirty, battery_pct, is_charging, peer_count, mesh_state,
      last_error, first_seen_at, last_seen_at`;

    const [devicesRes, eventsRes] = await Promise.all([
      q.build
        ? db.query(
            `SELECT ${deviceColumns}
             FROM pilot_devices
             WHERE pilot_build = $1
             ORDER BY last_seen_at DESC
             LIMIT $2`,
            [q.build.slice(0, 40), limit]
          )
        : db.query(
            `SELECT ${deviceColumns}
             FROM pilot_devices
             ORDER BY last_seen_at DESC
             LIMIT $1`,
            [limit]
          ),
      db.query(
        `SELECT id, pilot_key_fp, kind, severity, message, created_at
         FROM pilot_device_events
         ORDER BY created_at DESC
         LIMIT $1`,
        [Math.min(500, limit * 5)]
      )
    ]);

    return { devices: devicesRes.rows, events: eventsRes.rows };
  });

  app.get('/v1/support/devices/:fp/events', { preHandler: requireAdminAuth }, async (req, reply) => {
    const fp = (req.params as { fp?: string }).fp ?? '';
    if (!/^[0-9a-f]{12}$/.test(fp)) {
      return reply.code(400).send({ error: 'INVALID_DEVICE_FINGERPRINT' });
    }
    const q = req.query as { limit?: string };
    const limit = Math.min(500, Math.max(1, Number(q.limit ?? 100) || 100));
    const res = await db.query(
      `SELECT id, pilot_key_fp, kind, severity, message, stack, logs_tail, created_at
       FROM pilot_device_events
       WHERE pilot_key_fp = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [fp, limit]
    );
    return { events: res.rows };
  });
}
