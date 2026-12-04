import fs from 'node:fs';
import admin from 'firebase-admin';
import type { App as FirebaseApp } from 'firebase-admin/app';
import { getMessaging, type MulticastMessage } from 'firebase-admin/messaging';
import type { DbExecutor } from '../db/pool.js';
import {
  NOTIFICATION_CHANNEL_ID,
  NOTIFICATION_FCM_TYPE,
  type NotificationType
} from './notificationTypes.js';

export type FcmNotificationType = NotificationType;
export const FCM_MULTICAST_BATCH_SIZE = 500;

export interface SendResult {
  successCount: number;
  failureCount: number;
  messageIds: string[];
}

interface FirebaseAdminCompat {
  credential?: { cert?: (serviceAccount: Record<string, unknown>) => unknown };
  cert?: (serviceAccount: Record<string, unknown>) => unknown;
  initializeApp?: (options: { credential: unknown }) => FirebaseApp;
  getApps?: () => FirebaseApp[];
  apps?: FirebaseApp[];
  default?: FirebaseAdminCompat;
}

export class FcmService {
  private app: FirebaseApp | null = null;
  private isLiveFirebase = false;

  constructor(serviceAccountPath?: string) {
    // La credencial SIEMPRE viene de la variable de entorno. Nunca se asume
    // process.cwd() para evitar usar una clave real en tests/CI por accidente.
    const resolvedPath = serviceAccountPath ?? process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();

    if (!resolvedPath) {
      console.info('ℹ️ GOOGLE_APPLICATION_CREDENTIALS no definida. Usando modo FcmService Stub/Test.');
      return;
    }

    if (!fs.existsSync(resolvedPath)) {
      console.warn(`⚠️ GOOGLE_APPLICATION_CREDENTIALS apunta a un archivo inexistente. Usando modo FcmService Stub/Test: ${resolvedPath}`);
      return;
    }

    try {
      const json = JSON.parse(fs.readFileSync(resolvedPath, 'utf8')) as Record<string, unknown>;
      if (typeof json.private_key !== 'string' || json.private_key.includes('REPLACE_WITH_FIREBASE')) {
        console.info('ℹ️ Firebase service_account.json es una plantilla. Usando modo FcmService Stub/Test.');
        return;
      }

      const adminCompat = admin as unknown as FirebaseAdminCompat;
      const certFn =
        adminCompat.credential?.cert ??
        adminCompat.cert ??
        adminCompat.default?.credential?.cert ??
        adminCompat.default?.cert;
      const initFn = adminCompat.initializeApp ?? adminCompat.default?.initializeApp;
      if (typeof certFn !== 'function' || typeof initFn !== 'function') {
        console.info('ℹ️ Firebase admin cert/initializeApp no disponible. Usando modo Stub/Test.');
        return;
      }

      const apps = typeof adminCompat.getApps === 'function'
        ? adminCompat.getApps()
        : adminCompat.apps ?? [];
      this.app = apps[0] ?? initFn({
        credential: certFn(json)
      });
      this.isLiveFirebase = true;
      console.info('🔥 FCM_LIVE: Firebase Admin SDK inicializado con GOOGLE_APPLICATION_CREDENTIALS.');
    } catch (err) {
      console.warn('⚠️ No se pudo inicializar Firebase Admin desde GOOGLE_APPLICATION_CREDENTIALS:', err);
    }
  }

  public isLive(): boolean {
    return this.isLiveFirebase;
  }

  /**
   * Registra o actualiza el token FCM de un usuario en PostgreSQL
   */
  public async registerToken(
    db: DbExecutor,
    userId: string,
    token: string,
    platform: string = 'android'
  ): Promise<void> {
    await db.query(
      `INSERT INTO fcm_tokens (user_id, token, platform, updated_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (user_id, token) DO UPDATE
       SET platform = EXCLUDED.platform, updated_at = now()`,
      [userId, token, platform]
    );
  }

  /**
   * Obtiene los tokens FCM activos de un usuario respetando el consentimiento R15.
   * P3: delega en la versión por lote para que el coste en BD sea constante.
   */
  public async getActiveTokensForUser(
    db: DbExecutor,
    userId: string
  ): Promise<string[]> {
    const rows = await this.getActiveTokensByUsers(db, [userId]);
    return rows.filter((row) => row.userId === userId).map((row) => row.token);
  }

  /**
   * P3 — Tokens de N usuarios en una sola consulta, sin filtro de consentimiento.
   * Se usa donde el SQL de origen ya exige `consents.granted = TRUE` (SOS cercano).
   */
  public async getTokensByUsers(
    db: DbExecutor,
    userIds: string[]
  ): Promise<Array<{ userId: string; token: string }>> {
    const uniqueUserIds = Array.from(new Set(userIds));
    if (uniqueUserIds.length === 0) return [];

    const res = await db.query<{ user_id: string; token: string }>(
      `SELECT t.user_id::text AS user_id, t.token
       FROM fcm_tokens t
       WHERE t.user_id = ANY($1::uuid[])
       ORDER BY t.user_id, t.token`,
      [uniqueUserIds]
    );

    return res.rows.map((row) => ({ userId: String(row.user_id), token: row.token }));
  }

  /**
   * P3 — Una sola consulta para N usuarios.
   *
   * Regla GDPR/R15 corregida: se inspecciona el registro más reciente de
   * consentimiento `notifications` del usuario (incluidos los revocados).
   * - Sin registro previo -> permitido por defecto.
   * - Último registro con `granted = false` o `revoked_at IS NOT NULL` -> DENEGADO.
   */
  public async getActiveTokensByUsers(
    db: DbExecutor,
    userIds: string[]
  ): Promise<Array<{ userId: string; token: string }>> {
    const uniqueUserIds = Array.from(new Set(userIds));
    if (uniqueUserIds.length === 0) return [];

    const res = await db.query<{ user_id: string; token: string }>(
      `WITH requested AS (
         SELECT DISTINCT unnest($1::uuid[]) AS user_id
       ),
       latest_consent AS (
         SELECT DISTINCT ON (c.user_id) c.user_id, c.granted, c.revoked_at
         FROM consents c
         JOIN requested r ON r.user_id = c.user_id
         WHERE c.kind = 'notifications'
         ORDER BY c.user_id, c.created_at DESC
       ),
       allowed AS (
         SELECT r.user_id
         FROM requested r
         LEFT JOIN latest_consent c ON c.user_id = r.user_id
         WHERE c.user_id IS NULL OR (c.granted = TRUE AND c.revoked_at IS NULL)
       )
       SELECT t.user_id::text AS user_id, t.token
       FROM fcm_tokens t
       JOIN allowed a ON a.user_id = t.user_id
       ORDER BY t.user_id, t.token`,
      [uniqueUserIds]
    );

    return res.rows.map((row) => ({ userId: String(row.user_id), token: row.token }));
  }

  /**
   * Tokens activos de TODOS los usuarios respetando la regla GDPR/R15:
   * si el último consentimiento fue revocado o `granted = false`, se excluye.
   */
  public async getAllActiveTokens(db: DbExecutor): Promise<string[]> {
    const res = await db.query<{ token: string }>(
      `WITH latest_consent AS (
         SELECT DISTINCT ON (c.user_id) c.user_id, c.granted, c.revoked_at
         FROM consents c
         WHERE c.kind = 'notifications'
         ORDER BY c.user_id, c.created_at DESC
       )
       SELECT t.token
       FROM fcm_tokens t
       LEFT JOIN latest_consent c ON c.user_id = t.user_id
       WHERE c.user_id IS NULL OR (c.granted = TRUE AND c.revoked_at IS NULL)
       ORDER BY t.token`
    );
    return res.rows.map((row) => String(row.token));
  }

  /**
   * Envía una notificación multicast a una lista de tokens FCM, dividiendo
   * automáticamente en lotes de máximo 500 tokens (límite estricto de FCM).
   */
  public async sendMulticast(
    tokens: string[],
    notification: { title: string; body: string },
    data: Record<string, string>,
    channelId: string,
    priority: 'high' | 'normal' = 'normal'
  ): Promise<SendResult> {
    if (tokens.length === 0) {
      return { successCount: 0, failureCount: 0, messageIds: [] };
    }

    if (!this.isLiveFirebase || !this.app) {
      // Modo Stub / Test / CI: Simula envío exitoso para todos los tokens
      return {
        successCount: tokens.length,
        failureCount: 0,
        messageIds: tokens.map((_, i) => `mock-msg-id-${Date.now()}-${i}`)
      };
    }

    const messaging = getMessaging(this.app);
    let totalSuccess = 0;
    let totalFailure = 0;
    const messageIds: string[] = [];

    for (let offset = 0; offset < tokens.length; offset += FCM_MULTICAST_BATCH_SIZE) {
      const batch = tokens.slice(offset, offset + FCM_MULTICAST_BATCH_SIZE);
      const message: MulticastMessage = {
        tokens: batch,
        notification: {
          title: notification.title,
          body: notification.body
        },
        data,
        android: {
          priority: priority === 'high' ? 'high' : 'normal',
          notification: {
            channelId,
            sound: channelId === NOTIFICATION_CHANNEL_ID.SOS_PROXIMITY ? 'sos_alarm' : 'default',
            priority: priority === 'high' ? 'max' : 'default'
          }
        }
      };

      const response = await messaging.sendEachForMulticast(message);
      totalSuccess += response.successCount;
      totalFailure += response.failureCount;
      for (const res of response.responses) {
        if (res.messageId) messageIds.push(res.messageId);
      }
    }

    return {
      successCount: totalSuccess,
      failureCount: totalFailure,
      messageIds
    };
  }

  /**
   * 1. Notificación de SOS de proximidad (Radio 5 km)
   */
  public async sendSosProximity(
    tokens: string[],
    params: {
      sosId?: string;
      distanceKm?: string;
      bearing?: string;
      hasMedicalSheet?: string;
      rideId?: string;
      senderUserId?: string;
      lat?: number;
      lng?: number;
    }
  ): Promise<SendResult> {
    const bearingText = params.bearing ? ` al ${params.bearing}` : '';
    const distText = params.distanceKm ? `A ${params.distanceKm} km${bearingText}` : 'En tu zona (< 5 km)';
    return this.sendMulticast(
      tokens,
      {
        title: '🚨 SOS BIKER CERCANO',
        body: `${distText} — Auxilio solicitado`
      },
      {
        type: NOTIFICATION_FCM_TYPE.SOS_PROXIMITY,
        sosId: params.sosId ?? '',
        distanceKm: params.distanceKm ?? '0.0',
        bearing: params.bearing ?? 'Norte ⬆',
        hasMedicalSheet: params.hasMedicalSheet ?? 'false',
        lat: String(params.lat ?? 0),
        lng: String(params.lng ?? 0),
        ...(params.rideId ? { rideId: params.rideId } : {}),
        ...(params.senderUserId ? { senderUserId: params.senderUserId } : {})
      },
      NOTIFICATION_CHANNEL_ID.SOS_PROXIMITY,
      'high'
    );
  }

  /**
   * 2. Convocatoria / Invitación a Rodada
   */
  public async sendRideInvitation(
    tokens: string[],
    params: {
      rideId: string;
      clubName: string;
      rideTitle: string;
    }
  ): Promise<SendResult> {
    return this.sendMulticast(
      tokens,
      {
        title: `🏍️ Convocatoria: ${params.clubName}`,
        body: `Nueva rodada programada: "${params.rideTitle}"`
      },
      {
        type: NOTIFICATION_FCM_TYPE.RIDE_INVITATION,
        rideId: params.rideId,
        clubName: params.clubName
      },
      NOTIFICATION_CHANNEL_ID.RIDE_INVITATION,
      'high'
    );
  }

  /**
   * 3. Invitación de Club / Hermandad
   */
  public async sendClubInvitation(
    tokens: string[],
    params: {
      groupId: string;
      clubName: string;
      inviterName: string;
    }
  ): Promise<SendResult> {
    return this.sendMulticast(
      tokens,
      {
        title: '🤝 Invitación de Club',
        body: `${params.inviterName} te ha invitado a unirte a ${params.clubName}`
      },
      {
        type: NOTIFICATION_FCM_TYPE.CLUB_INVITATION,
        groupId: params.groupId,
        clubName: params.clubName
      },
      NOTIFICATION_CHANNEL_ID.CLUB_INVITATION,
      'normal'
    );
  }

  /**
   * 4. Mensaje Táctico Directo
   */
  public async sendDirectMessage(
    tokens: string[],
    params: {
      fromUserId: string;
      fromAlias: string;
      preview: string;
    }
  ): Promise<SendResult> {
    return this.sendMulticast(
      tokens,
      {
        title: `💬 Mensaje de ${params.fromAlias}`,
        body: params.preview
      },
      {
        type: NOTIFICATION_FCM_TYPE.DIRECT_MESSAGE,
        fromUserId: params.fromUserId,
        fromAlias: params.fromAlias
      },
      NOTIFICATION_CHANNEL_ID.DIRECT_MESSAGE,
      'normal'
    );
  }

  /**
   * 5. Chat táctico (Comparte canal con mensajes directos; NUNCA con SOS).
   */
  public async sendTacticalChat(
    tokens: string[],
    params: {
      groupId: string;
      fromUserId: string;
      fromAlias: string;
      preview: string;
    }
  ): Promise<SendResult> {
    return this.sendMulticast(
      tokens,
      {
        title: `💬 Chat táctico: ${params.fromAlias}`,
        body: params.preview
      },
      {
        type: NOTIFICATION_FCM_TYPE.TACTICAL_CHAT,
        groupId: params.groupId,
        fromUserId: params.fromUserId,
        fromAlias: params.fromAlias
      },
      NOTIFICATION_CHANNEL_ID.TACTICAL_CHAT,
      'normal'
    );
  }

  /**
   * 6. Señal de convoy (Comparte canal de chat; abre la cabina por deep-link).
   */
  public async sendConvoySignal(
    tokens: string[],
    params: {
      rideId: string;
      signal: string;
      fromAlias: string;
    }
  ): Promise<SendResult> {
    return this.sendMulticast(
      tokens,
      {
        title: `🏍️ Señal de convoy: ${params.signal}`,
        body: `${params.fromAlias} envió una señal al convoy`
      },
      {
        type: NOTIFICATION_FCM_TYPE.CONVOY_SIGNAL,
        rideId: params.rideId,
        signal: params.signal,
        fromAlias: params.fromAlias
      },
      NOTIFICATION_CHANNEL_ID.CONVOY_SIGNAL,
      'normal'
    );
  }

  /**
   * 7. Aviso de configuración remota actualizada (banner de mantenimiento, etc.).
   */
  public async sendAppConfigUpdated(
    tokens: string[],
    params: { title: string; body: string; configVersion?: number }
  ): Promise<SendResult> {
    return this.sendMulticast(
      tokens,
      { title: params.title, body: params.body },
      {
        type: NOTIFICATION_FCM_TYPE.APP_CONFIG_UPDATED,
        title: params.title,
        body: params.body,
        ...(params.configVersion !== undefined ? { configVersion: String(params.configVersion) } : {})
      },
      NOTIFICATION_CHANNEL_ID.APP_CONFIG_UPDATED,
      'normal'
    );
  }

  /**
   * 8. Aviso de nueva versión disponible para dispositivos sideload.
   */
  public async sendAppUpdateAvailable(
    tokens: string[],
    params: { title: string; body: string; versionCode?: number }
  ): Promise<SendResult> {
    return this.sendMulticast(
      tokens,
      { title: params.title, body: params.body },
      {
        type: NOTIFICATION_FCM_TYPE.APP_UPDATE_AVAILABLE,
        title: params.title,
        body: params.body,
        ...(params.versionCode !== undefined ? { versionCode: String(params.versionCode) } : {})
      },
      NOTIFICATION_CHANNEL_ID.APP_UPDATE_AVAILABLE,
      'normal'
    );
  }
}

export const defaultFcmService = new FcmService();
