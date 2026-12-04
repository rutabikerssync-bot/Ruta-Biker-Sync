import { randomBytes } from 'node:crypto';
import type { DbExecutor } from '../db/pool.js';
import { parseBytea } from '../db/bytea.js';
import { parseListLimit } from './pagination.js';
import {
  issueRideManifest,
  type CredentialKeyring,
  type RideManifestParticipant,
  type SignedRideManifest
} from './credentials.js';

export type ClubRouteManifestResult =
  | { kind: 'not_found' }
  | { kind: 'forbidden' }
  | { kind: 'ok'; body: SignedRideManifest & { publicKeys: Record<string, string> } };

export async function resolveClubRouteManifest(
  db: DbExecutor,
  routeId: string,
  uid: string,
  credentialKeyring: CredentialKeyring,
  limit = 50
): Promise<ClubRouteManifestResult> {
  const safeLimit = parseListLimit(limit);
  const routeRes = await db.query<{
    id: string;
    group_id: string;
    created_by: string;
    status: string;
    completed_at: string | null;
    manifest_ride_secret_key_hex: string | null;
    manifest_issued_at: string | null;
  }>(
    `SELECT id, group_id, created_by, status, completed_at, manifest_ride_secret_key_hex, manifest_issued_at
     FROM club_routes
     WHERE id = $1`,
    [routeId]
  );
  const route = routeRes.rows[0];
  if (!route) return { kind: 'not_found' };

  // Autorización ANTES de generar o escribir cualquier secreto en BD
  const [groupRes, membershipRes] = await Promise.all([
    db.query<{ principal_leader: string | null }>(
      `SELECT principal_leader FROM groups WHERE id = $1`,
      [route.group_id]
    ),
    db.query(
      `SELECT 1 FROM group_leaders WHERE group_id = $2 AND user_id = $3
       UNION
       SELECT 1 FROM club_route_rsvps WHERE route_id = $1 AND user_id = $3 AND status IN ('confirmed', 'en_route')
       UNION
       SELECT 1 FROM memberships WHERE group_id = $2 AND user_id = $3 AND invite_state = 'accepted'
       LIMIT 1`,
      [routeId, route.group_id, uid]
    )
  ]);

  const hostLeaderId = String(groupRes.rows[0]?.principal_leader ?? route.created_by);
  const isParticipant = membershipRes.rows.length > 0;
  if (!isParticipant && hostLeaderId !== uid) {
    return { kind: 'forbidden' };
  }

  let rideSecretKeyHex =
    typeof route.manifest_ride_secret_key_hex === 'string' &&
    /^[0-9a-fA-F]{64}$/.test(route.manifest_ride_secret_key_hex)
      ? route.manifest_ride_secret_key_hex.toLowerCase()
      : null;

  // Evita escrituras en cada GET: solo actualiza si falta el secreto o manifest_issued_at es NULL
  if (!rideSecretKeyHex) {
    const generated = randomBytes(32).toString('hex');
    const up = await db.query<{ manifest_ride_secret_key_hex: string }>(
      `UPDATE club_routes
       SET manifest_ride_secret_key_hex = COALESCE(manifest_ride_secret_key_hex, $2),
           manifest_issued_at = COALESCE(manifest_issued_at, now())
       WHERE id = $1
       RETURNING manifest_ride_secret_key_hex`,
      [routeId, generated]
    );
    rideSecretKeyHex = up.rows[0]?.manifest_ride_secret_key_hex ?? generated;
  } else if (route.manifest_issued_at === null) {
    await db.query(
      `UPDATE club_routes
       SET manifest_issued_at = now()
       WHERE id = $1 AND manifest_issued_at IS NULL`,
      [routeId]
    );
  }

  const partRes = await db.query<{
    user_id: string;
    is_leader: boolean;
    public_key: unknown;
    sos_public_key: unknown;
  }>(
    `WITH roster_uids AS (
       SELECT gl.user_id, true AS is_leader
       FROM group_leaders gl
       WHERE gl.group_id = $2
       UNION
       SELECT r.user_id, false AS is_leader
       FROM club_route_rsvps r
       WHERE r.route_id = $1 AND r.status IN ('confirmed', 'en_route')
       UNION
       SELECT m.user_id, false AS is_leader
       FROM memberships m
       WHERE m.group_id = $2 AND m.invite_state = 'accepted'
     ),
     merged AS (
       SELECT user_id, bool_or(is_leader) AS is_leader
       FROM roster_uids
       GROUP BY user_id
     )
     SELECT m.user_id, m.is_leader, u.public_key, u.sos_public_key
     FROM merged m
     JOIN users u ON u.id = m.user_id
     ORDER BY m.is_leader DESC, m.user_id ASC LIMIT $3`,
    [routeId, route.group_id, safeLimit]
  );

  const sosPublicKeys: Record<string, string> = {};
  const participants: RideManifestParticipant[] = partRes.rows.map((r) => {
    const pkBuf = parseBytea(r.public_key);
    const pkBase64 =
      pkBuf && pkBuf.length > 0
        ? pkBuf.toString('base64')
        : Buffer.from(String(r.user_id), 'utf8').toString('base64');
    const sosKey = parseBytea(r.sos_public_key);
    if (sosKey?.length === 32) {
      sosPublicKeys[String(r.user_id)] = sosKey.toString('base64');
    }
    return {
      uid: String(r.user_id),
      gid: String(route.group_id),
      statusKind: r.is_leader ? 'leader' : 'full',
      rideRole: r.is_leader ? 'capitan_rodada' : 'participante',
      pk: pkBase64
    };
  });

  const rideState =
    route.status === 'completed' || route.completed_at !== null ? 'COMPLETED' : 'ACTIVE';

  const signed = issueRideManifest(
    {
      rideId: String(route.id),
      hostGroupId: String(route.group_id),
      cohostGroupId: null,
      hostLeaderId,
      cohostLeaderId: null,
      routeHash: null,
      participants,
      rideSecretKeyHex,
      sosPublicKeys,
      rideState
    },
    credentialKeyring
  );

  return {
    kind: 'ok',
    body: {
      ...signed,
      publicKeys: credentialKeyring.getPublicKeyMap()
    }
  };
}
