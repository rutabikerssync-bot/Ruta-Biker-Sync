import { randomUUID } from 'node:crypto';
import type { DbExecutor } from '../db/pool.js';

/**
 * P3 — Consultas por lote para el cierre de rodada.
 *
 * Antes: N actualizaciones de telemetría, N actualizaciones de conteo, 2N
 * lecturas/escrituras de `rank_progress` y hasta ~15N inserciones de badges.
 * Ahora: 6 consultas fijas con independencia del número de participantes.
 */

export interface ParticipantTelemetry {
  userId: string;
  hasMeshContact: boolean;
  presencePct: number;
}

export async function batchUpdateParticipantTelemetry(
  db: DbExecutor,
  rideId: string,
  participants: ParticipantTelemetry[]
): Promise<void> {
  if (participants.length === 0) return;

  await db.query(
    `UPDATE ride_participants rp
     SET has_mesh_contact = v.has_mesh_contact,
         presence_pct = v.presence_pct
     FROM (
       SELECT u.user_id, u.has_mesh_contact, u.presence_pct
       FROM unnest($1::uuid[], $2::boolean[], $3::numeric[]) AS u(user_id, has_mesh_contact, presence_pct)
     ) v
     WHERE rp.ride_id = $4 AND rp.user_id = v.user_id`,
    [
      participants.map((p) => p.userId),
      participants.map((p) => Boolean(p.hasMeshContact)),
      participants.map((p) => Number(p.presencePct ?? 0)),
      rideId
    ]
  );
}

export interface RankCandidate {
  userId: string;
  rideRole?: string | null;
}

export interface RankProgressBefore {
  userId: string;
  validRides: number;
  totalKm: number;
  streakMonths: number;
  lastRideMonth: string | null;
}

export async function batchReadRankProgress(
  db: DbExecutor,
  userIds: string[]
): Promise<Map<string, RankProgressBefore>> {
  const unique = Array.from(new Set(userIds));
  const byUser = new Map<string, RankProgressBefore>();
  if (unique.length === 0) return byUser;

  const res = await db.query<{
    user_id: string;
    valid_rides: number | string;
    total_km: number | string;
    streak_months: number | string;
    last_ride_month: string | null;
  }>(
    `SELECT user_id::text AS user_id,
            valid_rides::int AS valid_rides,
            total_km::float AS total_km,
            streak_months::int AS streak_months,
            last_ride_month::text AS last_ride_month
     FROM rank_progress
     WHERE user_id = ANY($1::uuid[])`,
    [unique]
  );

  for (const row of res.rows) {
    byUser.set(String(row.user_id), {
      userId: String(row.user_id),
      validRides: Number(row.valid_rides ?? 0),
      totalKm: Number(row.total_km ?? 0),
      streakMonths: Number(row.streak_months ?? 0),
      lastRideMonth: row.last_ride_month ? String(row.last_ride_month) : null
    });
  }
  return byUser;
}

export interface SkippedParticipant {
  userId: string;
  reason: string;
}

/**
 * Marca todos los participantes elegibles en una sola sentencia.
 * El límite de 3 rodadas/día se comprueba por lote para preservar el motivo
 * exacto del trigger R6.6 sin depender de que una excepción abort el lote.
 */
export async function batchMarkCountedParticipants(
  db: DbExecutor,
  rideId: string,
  closedAtIso: string,
  candidates: RankCandidate[]
): Promise<{ counted: string[]; skipped: SkippedParticipant[] }> {
  const counted: string[] = [];
  const skipped: SkippedParticipant[] = [];
  if (candidates.length === 0) return { counted, skipped };

  const rideDay = new Date(closedAtIso).toISOString().slice(0, 10);
  const userIds = candidates.map((c) => c.userId);

  const dailyRes = await db.query<{ user_id: string; counted: number | string }>(
    `SELECT rp.user_id::text AS user_id, COUNT(*)::int AS counted
     FROM ride_participants rp
     JOIN rides r ON r.id = rp.ride_id
     WHERE rp.user_id = ANY($1::uuid[])
       AND rp.ride_id <> $2
       AND rp.counted_for_rank = true
       AND (COALESCE(r.closed_at, r.starts_at, now()) AT TIME ZONE 'UTC')::date = $3::date
     GROUP BY rp.user_id`,
    [userIds, rideId, rideDay]
  );

  const blocked = new Set(
    dailyRes.rows
      .filter((row) => Number(row.counted) >= 3)
      .map((row) => String(row.user_id))
  );

  const eligible = candidates.filter((candidate) => {
    if (!blocked.has(candidate.userId)) return true;
    skipped.push({
      userId: candidate.userId,
      reason: `R6.6: El usuario ${candidate.userId} ya alcanzó el máximo de 3 rodadas válidas en el día ${rideDay}`
    });
    return false;
  });
  if (eligible.length === 0) return { counted, skipped };

  try {
    const res = await db.query<{ user_id: string }>(
      `UPDATE ride_participants
       SET counted_for_rank = true, counted_at = $1
       WHERE ride_id = $2
         AND counted_for_rank = false
         AND user_id = ANY($3::uuid[])
       RETURNING user_id::text AS user_id`,
      [closedAtIso, rideId, eligible.map((c) => c.userId)]
    );
    counted.push(...res.rows.map((row) => String(row.user_id)));
  } catch (error) {
    // Fallback defensivo: el trigger puede rechazar un participante por una
    // condición no detectada arriba. Se conserva el skip individual original.
    for (const candidate of eligible) {
      try {
        const res = await db.query<{ user_id: string }>(
          `UPDATE ride_participants
           SET counted_for_rank = true, counted_at = $1
           WHERE ride_id = $2 AND user_id = $3
           RETURNING user_id::text AS user_id`,
          [closedAtIso, rideId, candidate.userId]
        );
        if (res.rows.length > 0) counted.push(String(res.rows[0].user_id));
      } catch (individualError) {
        skipped.push({ userId: candidate.userId, reason: (individualError as Error).message });
      }
    }
  }

  return { counted, skipped };
}

export interface RankUpsertEntry {
  userId: string;
  streakMonths: number;
  lastRideMonth: string;
  earnedXp: number;
}

export async function batchUpsertRankProgress(
  db: DbExecutor,
  distanceKm: number,
  entries: RankUpsertEntry[]
): Promise<void> {
  if (entries.length === 0) return;

  await db.query(
    `INSERT INTO rank_progress (user_id, valid_rides, total_km, streak_months, last_ride_month, xp)
     SELECT b.user_id,
            1 AS valid_rides,
            $2::float AS total_km,
            b.streak_months AS streak_months,
            b.last_ride_month AS last_ride_month,
            b.earned_xp AS xp
     FROM unnest($1::uuid[], $3::int[], $4::text[], $5::int[])
          AS b(user_id, streak_months, last_ride_month, earned_xp)
     ON CONFLICT (user_id) DO UPDATE SET
       valid_rides = rank_progress.valid_rides + 1,
       total_km = rank_progress.total_km + $2::float,
       streak_months = EXCLUDED.streak_months,
       last_ride_month = EXCLUDED.last_ride_month,
       xp = rank_progress.xp + EXCLUDED.xp`,
    [
      entries.map((entry) => entry.userId),
      Number(distanceKm),
      entries.map((entry) => entry.streakMonths),
      entries.map((entry) => entry.lastRideMonth),
      entries.map((entry) => entry.earnedXp)
    ]
  );
}

export interface BadgeProgress {
  userId: string;
  totalKm: number;
  validRides: number;
  streakMonths: number;
  ride: {
    started_at_night?: boolean;
    rained?: boolean;
    offline_minutes?: number;
    elevation_gain_m?: number;
  };
}

const MILEAGE_MILESTONES: Array<[number, string]> = [
  [10, 'km_10_primeros_pasos'],
  [50, 'km_50_rodador'],
  [100, 'km_100_caminante'],
  [500, 'km_500_viajero'],
  [1000, 'km_1000_explorador'],
  [5000, 'km_5000_aventurero'],
  [10000, 'km_10000_trotamundos'],
  [25000, 'km_25000_cartografo'],
  [50000, 'km_50000_nomada'],
  [100000, 'km_100000_legendario']
];

const STREAK_MILESTONES: Array<[number, string]> = [
  [3, 'streak_3_meses'],
  [6, 'streak_6_meses'],
  [12, 'streak_12_meses'],
  [24, 'streak_24_imparable'],
  [36, 'streak_36_eterno']
];

export function badgeCodesForProgress(progress: BadgeProgress): string[] {
  const codes: string[] = [];

  for (const [km, code] of MILEAGE_MILESTONES) {
    if (progress.totalKm >= km) codes.push(code);
  }
  if (progress.validRides >= 1) codes.push('exp_primera_rodada');
  for (const [months, code] of STREAK_MILESTONES) {
    if (progress.streakMonths >= months) codes.push(code);
  }
  if (progress.ride.started_at_night) codes.push('exp_rodada_nocturna');
  if (progress.ride.rained) codes.push('exp_bajo_la_lluvia');
  if ((progress.ride.offline_minutes ?? 0) >= 30) codes.push('exp_sin_cobertura');
  if ((progress.ride.elevation_gain_m ?? 0) >= 500) codes.push('exp_rodada_montana');

  return codes;
}

export async function awardBadgesBatch(db: DbExecutor, users: BadgeProgress[]): Promise<void> {
  const rows = users.flatMap((user) =>
    badgeCodesForProgress(user).map((code) => ({
      id: randomUUID(),
      code,
      userId: user.userId
    }))
  );
  if (rows.length === 0) return;

  await db.query(
    `INSERT INTO badges (id, family, code, receiver)
     SELECT b.id, 'achievement', b.code, b.user_id
     FROM unnest($1::uuid[], $2::text[], $3::uuid[]) AS b(id, code, user_id)
     ON CONFLICT DO NOTHING`,
    [rows.map((row) => row.id), rows.map((row) => row.code), rows.map((row) => row.userId)]
  );
}
