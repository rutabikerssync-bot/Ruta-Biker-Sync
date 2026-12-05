import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { DbExecutor } from '../db/pool.js';
import type { FcmService } from './fcm.js';
import { calculateBearingDegrees, degreesToCardinal } from './geo.js';
import { listLimitOf } from './pagination.js';
import { isLeaderOfUsersClub, isValidUuid, sharesActiveClubWithUser } from './clubAccessGuards.js';

const TriggerSosSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  hasMedicalSheet: z.boolean().optional().default(false),
  radiusKm: z.number().min(0.5).max(50.0).optional().default(5.0),
  notes: z.string().max(250).optional(),
  source: z.enum(['app', 'ble_mesh']).optional().default('app'),
  meshPacketId: z.string().optional()
});

interface NearbyRescuerRow {
  user_id: string;
  lat: number;
  lng: number;
  distance_km: number | string;
}

interface NearbySosRow {
  id: string;
  user_id: string;
  emitter_alias: string | null;
  latitude: number;
  longitude: number;
  has_medical_sheet: boolean;
  notes: string | null;
  source: string | null;
  mesh_packet_id: string | null;
  created_at: string;
  distance_km: number | string;
}

const SOS_DISPATCH_CONCURRENCY = 20;
const MIN_SOS_RADIUS_KM = 0.5;
const MAX_SOS_RADIUS_KM = 50.0;

/**
 * Calcula un bounding box en grados acorde a `radiusKm` y latitud para filtrar
 * rápido sin recortar radios mayores a 5 km (hasta 50 km).
 */
export function computeSosBoundingBoxDeltas(
  latitude: number,
  radiusKm: number
): { latDelta: number; lngDelta: number } {
  const safeRadius = Math.min(MAX_SOS_RADIUS_KM, Math.max(MIN_SOS_RADIUS_KM, radiusKm));
  const latDelta = safeRadius / 110.5 + 0.01;
  const cosLat = Math.max(0.05, Math.abs(Math.cos((latitude * Math.PI) / 180)));
  const lngDelta = Math.min(180, safeRadius / (111.32 * cosLat) + 0.01);
  return { latDelta, lngDelta };
}

/**
 * Regla GDPR/R15 corregida: inspecciona el registro más reciente de `emergency_package`
 * sin ignorar los revocados. Si el último registro tiene `granted = false` o
 * `revoked_at IS NOT NULL`, deniega acceso.
 */
async function isEmergencyPackageConsentDenied(db: DbExecutor, userId: string): Promise<boolean> {
  const res = await db.query<{ granted: boolean; revoked_at: string | null }>(
    `SELECT granted, revoked_at
     FROM consents
     WHERE user_id = $1 AND kind = 'emergency_package'
     ORDER BY created_at DESC
     LIMIT 1`,
    [userId]
  );
  const latest = res.rows[0];
  if (!latest) return false;
  return latest.granted === false || latest.revoked_at !== null;
}

/** Comprueba si el usuario tiene consentimiento `emergency_package` concedido y vigente. */
async function hasActiveEmergencyConsent(db: DbExecutor, userId: string): Promise<boolean> {
  const res = await db.query<{ granted: boolean; revoked_at: string | null }>(
    `SELECT granted, revoked_at
     FROM consents
     WHERE user_id = $1 AND kind = 'emergency_package'
     ORDER BY created_at DESC
     LIMIT 1`,
    [userId]
  );
  const latest = res.rows[0];
  return Boolean(latest && latest.granted === true && latest.revoked_at === null);
}

/**
 * Despacha notificaciones SOS en paralelo con concurrencia acotada
 * (reemplaza el bucle secuencial `for ... await` por lotes concurrentes).
 */
export async function dispatchSosNotificationsInBatches(
  fcmService: FcmService,
  rescuers: readonly NearbyRescuerRow[],
  tokensByRescuer: ReadonlyMap<string, string[]>,
  sosContext: {
    sosId: string;
    latitude: number;
    longitude: number;
    hasMedicalSheet: boolean;
  },
  concurrency: number = SOS_DISPATCH_CONCURRENCY
): Promise<string[]> {
  const targets = rescuers
    .map((row) => ({
      row,
      tokens: tokensByRescuer.get(String(row.user_id)) ?? []
    }))
    .filter((item) => item.tokens.length > 0);

  const notifiedUserIds: string[] = [];
  const step = Math.max(1, concurrency);

  for (let i = 0; i < targets.length; i += step) {
    const batch = targets.slice(i, i + step);
    const settled = await Promise.allSettled(
      batch.map(async ({ row, tokens }) => {
        const dist = parseFloat(Number(row.distance_km).toFixed(1));
        const bearingDeg = calculateBearingDegrees(
          row.lat,
          row.lng,
          sosContext.latitude,
          sosContext.longitude
        );
        const cardinal = degreesToCardinal(bearingDeg);
        await fcmService.sendSosProximity(tokens, {
          sosId: sosContext.sosId,
          distanceKm: dist.toString(),
          bearing: cardinal,
          hasMedicalSheet: sosContext.hasMedicalSheet ? 'true' : 'false',
          lat: sosContext.latitude,
          lng: sosContext.longitude
        });
        return String(row.user_id);
      })
    );
    for (const outcome of settled) {
      if (outcome.status === 'fulfilled') {
        notifiedUserIds.push(outcome.value);
      }
    }
  }

  return notifiedUserIds;
}

export interface RegisterSosRoutesOptions {
  db: DbExecutor;
  fcmService: FcmService;
  requireUserId: (req: FastifyRequest, reply: FastifyReply) => string | null;
}

export function registerSosRoutes(
  app: FastifyInstance,
  { db, fcmService, requireUserId }: RegisterSosRoutesOptions
): void {
  app.post('/v1/sos', async (req, reply) => {
    const uid = requireUserId(req, reply);
    if (!uid) return;

    const parsed = TriggerSosSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
    }

    if (await isEmergencyPackageConsentDenied(db, uid)) {
      return reply.code(403).send({
        error: 'EMERGENCY_PACKAGE_CONSENT_REQUIRED',
        message: 'Se requiere consentimiento de paquete de emergencia para detonar el radar SOS'
      });
    }

    const {
      latitude,
      longitude,
      hasMedicalSheet = false,
      radiusKm = 5.0,
      notes = null,
      source = 'app',
      meshPacketId = null
    } = parsed.data;

    if (meshPacketId) {
      const existing = await db.query(
        `SELECT id, created_at, status FROM sos_events WHERE mesh_packet_id = $1 LIMIT 1`,
        [meshPacketId]
      );
      if (existing.rows.length > 0) {
        return reply.code(200).send({
          success: true,
          sosId: existing.rows[0].id,
          latitude,
          longitude,
          radiusKm,
          hasMedicalSheet,
          source,
          meshPacketId,
          duplicate: true,
          nearbyDetectedCount: 0,
          notifiedUsersCount: 0,
          notifiedUserIds: [],
          createdAt: existing.rows[0].created_at
        });
      }
    }

    const sosRes = await db.query(
      `INSERT INTO sos_events (user_id, latitude, longitude, has_medical_sheet, radius_km, status, notes, source, mesh_packet_id)
       VALUES ($1, $2, $3, $4, $5, 'active', $6, $7, $8)
       RETURNING id, created_at`,
      [uid, latitude, longitude, hasMedicalSheet, radiusKm, notes, source, meshPacketId]
    );
    const sosEvent = sosRes.rows[0];

    await db.query(
      `INSERT INTO ephemeral_telemetry (user_id, lat, lng, heading, speed, recorded_at, created_at)
       VALUES ($1, $2, $3, 0.0, 0.0, NOW(), NOW())`,
      [uid, latitude, longitude]
    );

    const { latDelta, lngDelta } = computeSosBoundingBoxDeltas(latitude, radiusKm);
    const nearbyRes = await db.query<NearbyRescuerRow>(
      `WITH latest_telemetry AS (
         SELECT DISTINCT ON (user_id) user_id, lat, lng, recorded_at
         FROM ephemeral_telemetry
         WHERE recorded_at >= NOW() - INTERVAL '30 minutes'
           AND lat BETWEEN ($1 - $6::double precision) AND ($1 + $6::double precision)
           AND lng BETWEEN ($2 - $7::double precision) AND ($2 + $7::double precision)
         ORDER BY user_id, recorded_at DESC
       ),
       latest_em AS (
         SELECT DISTINCT ON (user_id) user_id, granted, revoked_at
         FROM consents
         WHERE kind = 'emergency_package'
         ORDER BY user_id, created_at DESC
       ),
       latest_notif AS (
         SELECT DISTINCT ON (user_id) user_id, granted, revoked_at
         FROM consents
         WHERE kind = 'notifications'
         ORDER BY user_id, created_at DESC
       )
       SELECT
         t.user_id,
         t.lat,
         t.lng,
         (
           6371.0 * 2.0 * ASIN(
             SQRT(
               POWER(SIN(RADIANS(t.lat - $1) / 2.0), 2) +
               COS(RADIANS($1)) * COS(RADIANS(t.lat)) *
               POWER(SIN(RADIANS(t.lng - $2) / 2.0), 2)
             )
           )
         ) AS distance_km
       FROM latest_telemetry t
       JOIN latest_em c_em
         ON c_em.user_id = t.user_id AND c_em.granted = TRUE AND c_em.revoked_at IS NULL
       JOIN latest_notif c_notif
         ON c_notif.user_id = t.user_id AND c_notif.granted = TRUE AND c_notif.revoked_at IS NULL
       WHERE t.user_id != $3
         AND (
           6371.0 * 2.0 * ASIN(
             SQRT(
               POWER(SIN(RADIANS(t.lat - $1) / 2.0), 2) +
               COS(RADIANS($1)) * COS(RADIANS(t.lat)) *
               POWER(SIN(RADIANS(t.lng - $2) / 2.0), 2)
             )
           )
         ) <= $4
       ORDER BY distance_km ASC LIMIT $5`,
      [latitude, longitude, uid, radiusKm, listLimitOf(req), latDelta, lngDelta]
    );

    const tokensByRescuer = new Map<string, string[]>();
    for (const row of await fcmService.getTokensByUsers(
      db,
      nearbyRes.rows.map((r) => String(r.user_id))
    )) {
      const list = tokensByRescuer.get(row.userId) ?? [];
      list.push(row.token);
      tokensByRescuer.set(row.userId, list);
    }

    const notifiedUserIds = await dispatchSosNotificationsInBatches(
      fcmService,
      nearbyRes.rows,
      tokensByRescuer,
      {
        sosId: String(sosEvent.id),
        latitude,
        longitude,
        hasMedicalSheet
      }
    );

    return reply.code(201).send({
      success: true,
      sosId: sosEvent.id,
      latitude,
      longitude,
      radiusKm,
      hasMedicalSheet,
      source,
      meshPacketId,
      nearbyDetectedCount: nearbyRes.rows.length,
      notifiedUsersCount: notifiedUserIds.length,
      notifiedUserIds,
      createdAt: sosEvent.created_at
    });
  });

  app.get('/v1/sos/nearby', async (req, reply) => {
    const uid = requireUserId(req, reply);
    if (!uid) return;

    if (await isEmergencyPackageConsentDenied(db, uid)) {
      return reply.code(403).send({
        error: 'EMERGENCY_PACKAGE_CONSENT_REQUIRED',
        message: 'Se requiere consentimiento de paquete de emergencia para acceder al radar de proximidad'
      });
    }

    const query = req.query as { lat?: string; lng?: string; radiusKm?: string };
    const hasExplicitCoords = query.lat !== undefined || query.lng !== undefined;
    let userLat = query.lat !== undefined && query.lat.trim() !== '' ? Number(query.lat) : NaN;
    let userLng = query.lng !== undefined && query.lng.trim() !== '' ? Number(query.lng) : NaN;
    if (
      hasExplicitCoords &&
      (!Number.isFinite(userLat) ||
        !Number.isFinite(userLng) ||
        userLat < -90 ||
        userLat > 90 ||
        userLng < -180 ||
        userLng > 180)
    ) {
      return reply.code(400).send({
        error: 'INVALID_COORDINATES',
        message: 'Las coordenadas lat (-90..90) y lng (-180..180) deben ser válidas'
      });
    }

    const rawRadius = query.radiusKm !== undefined ? Number(query.radiusKm) : 5.0;
    const radiusKm = Number.isFinite(rawRadius)
      ? Math.min(MAX_SOS_RADIUS_KM, Math.max(MIN_SOS_RADIUS_KM, rawRadius))
      : 5.0;

    if (!hasExplicitCoords) {
      const locRes = await db.query<{ lat: number; lng: number }>(
        `SELECT lat, lng FROM ephemeral_telemetry WHERE user_id = $1 ORDER BY recorded_at DESC LIMIT 1`,
        [uid]
      );
      if (locRes.rows.length === 0) {
        return reply.code(200).send({ count: 0, sosAlerts: [] });
      }
      userLat = locRes.rows[0].lat;
      userLng = locRes.rows[0].lng;
    }

    const { latDelta, lngDelta } = computeSosBoundingBoxDeltas(userLat, radiusKm);
    const sosRows = await db.query<NearbySosRow>(
      `SELECT
         s.id,
         s.user_id,
         s.latitude,
         s.longitude,
         s.has_medical_sheet,
         s.radius_km,
         s.created_at,
         s.notes,
         s.source,
         s.mesh_packet_id,
         u.display_name AS emitter_alias,
         (
           6371.0 * 2.0 * ASIN(
             SQRT(
               POWER(SIN(RADIANS(s.latitude - $1) / 2.0), 2) +
               COS(RADIANS($1)) * COS(RADIANS(s.latitude)) *
               POWER(SIN(RADIANS(s.longitude - $2) / 2.0), 2)
             )
           )
         ) AS distance_km
       FROM sos_events s
       JOIN users u ON u.id = s.user_id
       WHERE s.status = 'active'
         AND s.user_id != $3
         AND s.created_at >= NOW() - INTERVAL '6 hours'
         AND s.latitude BETWEEN ($1 - $6::double precision) AND ($1 + $6::double precision)
         AND s.longitude BETWEEN ($2 - $7::double precision) AND ($2 + $7::double precision)
         AND (
           6371.0 * 2.0 * ASIN(
             SQRT(
               POWER(SIN(RADIANS(s.latitude - $1) / 2.0), 2) +
               COS(RADIANS($1)) * COS(RADIANS(s.latitude)) *
               POWER(SIN(RADIANS(s.longitude - $2) / 2.0), 2)
             )
           )
         ) <= $4
       ORDER BY distance_km ASC LIMIT $5`,
      [userLat, userLng, uid, radiusKm, listLimitOf(req), latDelta, lngDelta]
    );

    const alerts = sosRows.rows.map((row) => {
      const dist = parseFloat(Number(row.distance_km).toFixed(1));
      const bearingDeg = calculateBearingDegrees(userLat, userLng, row.latitude, row.longitude);
      return {
        id: row.id,
        userId: row.user_id,
        emitterAlias: row.emitter_alias ?? 'Compañero Motero',
        latitude: row.latitude,
        longitude: row.longitude,
        distanceKm: dist,
        bearing: degreesToCardinal(bearingDeg),
        hasMedicalSheet: Boolean(row.has_medical_sheet),
        notes: row.notes,
        source: row.source ?? 'app',
        meshPacketId: row.mesh_packet_id ?? null,
        createdAt: row.created_at
      };
    });

    return reply.code(200).send({ count: alerts.length, sosAlerts: alerts });
  });

  app.get('/v1/sos/:id', async (req, reply) => {
    const uid = requireUserId(req, reply);
    if (!uid) return;

    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) {
      return reply.code(400).send({ error: 'INVALID_SOS_ID' });
    }

    const sosRes = await db.query(
      `SELECT s.*, u.display_name AS emitter_alias
       FROM sos_events s
       JOIN users u ON u.id = s.user_id
       WHERE s.id = $1`,
      [id]
    );
    if (sosRes.rows.length === 0) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: 'Evento SOS no encontrado' });
    }

    const s = sosRes.rows[0];
    const isOwnerOrResolver = s.user_id === uid || s.resolved_by === uid;
    const isClubPeer = isOwnerOrResolver
      ? true
      : await sharesActiveClubWithUser(db, uid, String(s.user_id));
    const isActiveRescuer =
      !isClubPeer && s.status === 'active' ? await hasActiveEmergencyConsent(db, uid) : false;

    if (!isOwnerOrResolver && !isClubPeer && !isActiveRescuer) {
      return reply.code(403).send({
        error: 'FORBIDDEN',
        message: 'No tienes autorización para consultar este evento SOS'
      });
    }

    return reply.code(200).send({
      id: s.id,
      userId: s.user_id,
      emitterAlias: s.emitter_alias ?? 'Compañero Motero',
      latitude: s.latitude,
      longitude: s.longitude,
      status: s.status,
      hasMedicalSheet: Boolean(s.has_medical_sheet),
      radiusKm: s.radius_km,
      source: s.source ?? 'app',
      meshPacketId: s.mesh_packet_id ?? null,
      createdAt: s.created_at,
      resolvedAt: s.resolved_at,
      resolvedBy: s.resolved_by,
      notes: s.notes
    });
  });

  app.post('/v1/sos/:id/resolve', async (req, reply) => {
    const uid = requireUserId(req, reply);
    if (!uid) return;

    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) {
      return reply.code(400).send({ error: 'INVALID_SOS_ID' });
    }

    const existingRes = await db.query<{ id: string; user_id: string; status: string }>(
      `SELECT id, user_id, status FROM sos_events WHERE id = $1`,
      [id]
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: 'Evento SOS no encontrado' });
    }

    const authorized =
      existing.user_id === uid || (await isLeaderOfUsersClub(db, uid, existing.user_id));
    if (!authorized) {
      return reply.code(403).send({
        error: 'FORBIDDEN',
        message: 'Solo el emisor del SOS o un líder de su club puede resolver esta emergencia'
      });
    }

    const updateRes = await db.query(
      `UPDATE sos_events
       SET status = 'resolved', resolved_at = NOW(), resolved_by = $1
       WHERE id = $2 AND status = 'active'
       RETURNING id, resolved_at`,
      [uid, id]
    );
    if (updateRes.rows.length === 0) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: 'Evento SOS no encontrado o ya resuelto' });
    }

    return reply.code(200).send({
      success: true,
      sosId: id,
      status: 'resolved',
      resolvedAt: updateRes.rows[0].resolved_at
    });
  });
}
