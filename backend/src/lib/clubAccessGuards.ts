import type { DbExecutor } from '../db/pool.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value);
}

/**
 * Resuelve en UNA sola consulta SQL qué usuarios de `userIds` son miembros
 * activos (`full`/`prospect` con `invite_state = 'accepted'`) o líderes del club.
 * Elimina el patrón N+1 en `/v1/notifications/send` (1 consulta en lugar de 1+N).
 */
export async function findActiveClubMembers(
  db: DbExecutor,
  groupId: string,
  userIds: readonly string[]
): Promise<Set<string>> {
  const uniqueIds = Array.from(new Set(userIds));
  if (uniqueIds.length === 0) return new Set();

  const res = await db.query<{ user_id: string }>(
    `SELECT DISTINCT user_id::text AS user_id
     FROM (
       SELECT m.user_id
       FROM memberships m
       WHERE m.group_id = $1
         AND m.user_id = ANY($2::uuid[])
         AND m.status_kind IN ('full', 'prospect')
         AND m.invite_state = 'accepted'
       UNION
       SELECT gl.user_id
       FROM group_leaders gl
       WHERE gl.group_id = $1
         AND gl.user_id = ANY($2::uuid[])
     ) members`,
    [groupId, uniqueIds]
  );

  return new Set(res.rows.map((row) => String(row.user_id)));
}

/** Comprueba si `userId` es líder activo del club `groupId`. */
export async function isActiveClubLeader(
  db: DbExecutor,
  groupId: string,
  userId: string
): Promise<boolean> {
  const res = await db.query(
    `SELECT 1 FROM group_leaders WHERE group_id = $1 AND user_id = $2 LIMIT 1`,
    [groupId, userId]
  );
  return res.rows.length > 0;
}

/** Comprueba si `userId` es líder de alguno de los grupos anfitrión/coanfitrión de una rodada. */
export async function isRideHostOrCohostLeader(
  db: DbExecutor,
  rideId: string,
  userId: string
): Promise<{ found: boolean; authorized: boolean }> {
  const rideRes = await db.query<{
    id: string;
    host_group: string;
    cohost_group: string | null;
    host_leader: string;
    cohost_leader: string | null;
  }>(
    `SELECT id, host_group, cohost_group, host_leader, cohost_leader
     FROM rides
     WHERE id = $1`,
    [rideId]
  );
  const ride = rideRes.rows[0];
  if (!ride) return { found: false, authorized: false };

  if (ride.host_leader === userId || ride.cohost_leader === userId) {
    return { found: true, authorized: true };
  }

  const groupIds = ride.cohost_group ? [ride.host_group, ride.cohost_group] : [ride.host_group];
  const leaderRes = await db.query(
    `SELECT 1 FROM group_leaders WHERE group_id = ANY($1::uuid[]) AND user_id = $2 LIMIT 1`,
    [groupIds, userId]
  );
  return { found: true, authorized: leaderRes.rows.length > 0 };
}

/** Comprueba si `actorId` es líder de algún club al que pertenece `targetUserId`. */
export async function isLeaderOfUsersClub(
  db: DbExecutor,
  actorId: string,
  targetUserId: string
): Promise<boolean> {
  const res = await db.query(
    `SELECT 1
     FROM group_leaders gl
     WHERE gl.user_id = $1
       AND (
         EXISTS (
           SELECT 1 FROM memberships m
           WHERE m.group_id = gl.group_id AND m.user_id = $2 AND m.invite_state = 'accepted'
         )
         OR EXISTS (
           SELECT 1 FROM group_leaders gl2
           WHERE gl2.group_id = gl.group_id AND gl2.user_id = $2
         )
       )
     LIMIT 1`,
    [actorId, targetUserId]
  );
  return res.rows.length > 0;
}

/** Comprueba si `actorId` comparte club activo con `targetUserId`. */
export async function sharesActiveClubWithUser(
  db: DbExecutor,
  actorId: string,
  targetUserId: string
): Promise<boolean> {
  const res = await db.query(
    `WITH user_groups AS (
       SELECT group_id FROM memberships WHERE user_id = $2 AND invite_state = 'accepted'
       UNION
       SELECT group_id FROM group_leaders WHERE user_id = $2
     )
     SELECT 1
     FROM user_groups ug
     WHERE EXISTS (
       SELECT 1 FROM memberships m
       WHERE m.group_id = ug.group_id AND m.user_id = $1 AND m.invite_state = 'accepted'
     ) OR EXISTS (
       SELECT 1 FROM group_leaders gl
       WHERE gl.group_id = ug.group_id AND gl.user_id = $1
     )
     LIMIT 1`,
    [actorId, targetUserId]
  );
  return res.rows.length > 0;
}
