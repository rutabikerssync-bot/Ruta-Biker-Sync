/**
 * Rutas de configuración remota, metadata de release y avisos push globales.
 *
 * Las dos GET son públicas y no demandan autenticación: la app las consulta
 * antes de iniciar sesión. El broadcast exige la misma clave de administración
 * que el resto de `/v1/ops/*` y nunca expone tokens ni credenciales FCM.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { DbExecutor } from '../db/pool.js';
import type { FcmService } from './fcm.js';
import { readAppConfig, readAppUpdate } from './appUpdates.js';
import {
  NOTIFICATION_CHANNEL_ID,
  NOTIFICATION_FCM_TYPE,
  type NotificationType
} from './notificationTypes.js';

export interface AppReleaseRoutesOptions {
  db: DbExecutor;
  fcmService: FcmService;
  requireAdminAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

const NotifyAppSchema = z.object({
  type: z.enum(['config_updated', 'app_update']),
  title: z.string().min(1).max(120),
  message: z.string().min(1).max(500)
});

const NOTIFY_TYPE_MAP = {
  config_updated: 'APP_CONFIG_UPDATED',
  app_update: 'APP_UPDATE_AVAILABLE'
} as const satisfies Record<string, NotificationType>;

export function registerAppReleaseRoutes(
  app: FastifyInstance,
  { db, fcmService, requireAdminAuth }: AppReleaseRoutesOptions
): void {
  app.get('/v1/app/config', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return reply.send(await readAppConfig());
  });

  app.get('/v1/app/update', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return reply.send(await readAppUpdate());
  });

  app.post(
    '/v1/ops/app/notify',
    {
      preHandler: requireAdminAuth,
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } }
    },
    async (req, reply) => {
      const parsed = NotifyAppSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
      }

      const { type, title, message } = parsed.data;
      const notificationType: NotificationType = NOTIFY_TYPE_MAP[type];

      // Se lee el estado publicado para que el data payload sea coherente con
      // lo que el dispositivo obtendrá al refrescar.
      const [config, update, tokens] = await Promise.all([
        readAppConfig(),
        readAppUpdate(),
        fcmService.getAllActiveTokens(db)
      ]);

      const data: Record<string, string> = {
        type: NOTIFICATION_FCM_TYPE[notificationType],
        title,
        body: message
      };
      if (notificationType === 'APP_CONFIG_UPDATED') {
        data.configVersion = String(config.configVersion);
      } else {
        data.versionCode = String(update.versionCode);
      }

      const result =
        notificationType === 'APP_CONFIG_UPDATED'
          ? await fcmService.sendAppConfigUpdated(tokens, {
              title,
              body: message,
              configVersion: config.configVersion
            })
          : await fcmService.sendAppUpdateAvailable(tokens, {
              title,
              body: message,
              versionCode: update.versionCode
            });

      reply.header('Cache-Control', 'no-store');
      return reply.send({
        type: data.type,
        channelId: NOTIFICATION_CHANNEL_ID[notificationType],
        recipients: tokens.length,
        successCount: result.successCount,
        failureCount: result.failureCount,
        live: fcmService.isLive()
      });
    }
  );
}
