/**
 * Rodadas Abiertas — proyección pública segura.
 *
 * `club_routes` tiene FORCE ROW LEVEL SECURITY y devuelve columnas sensibles
 * (clave del manifiesto). La web pública NUNCA consulta esa tabla: lee exclusivamente
 * `public_ride_listings`, una proyección sin RLS escrita por el backend con datos
 * explícitamente públicos (club, capitán alias, recorrido, paradas y redes del club).
 */
import { randomBytes } from 'node:crypto';
import type { DbExecutor, RlsDbExecutor } from '../db/pool.js';
import { withUserDb } from '../db/withUserDb.js';

type Row = Record<string, unknown>;

export interface PublicRideClubView {
  name: string;
  logoUrl: string | null;
  facebookUrl: string | null;
  instagramUrl: string | null;
  whatsappGroupUrl: string | null;
}

export interface PublicRideProjection {
  slug: string;
  title: string;
  description: string | null;
  startsAt: unknown;
  endsAt: unknown;
  status: string;
  club: PublicRideClubView;
  captain: { alias: string };
  meetingPointName: string | null;
  destinationName: string | null;
  difficulty: string | null;
  maxParticipants: number | null;
  requirements: string | null;
  estimatedDistanceKm: number | null;
  estimatedDurationMin: number | null;
  routeGeojson: unknown;
  stops: unknown[];
  confirmedParticipants: unknown[];
  joinPath: string;
}

export interface PublicRideCard {
  slug: string;
  title: string;
  startsAt: unknown;
  clubName: string;
  countryCode: string | null;
  meetingPointName: string | null;
  destinationName: string | null;
  estimatedDistanceKm: number | null;
  url: string;
}

export interface PublicRideRouteRow {
  id: string;
  group_id: string;
  created_by: string;
  title: string;
  description?: string | null;
  starts_at?: string | Date | null;
  ends_at?: string | Date | null;
  status: string;
  is_public?: boolean;
  public_slug?: string | null;
  difficulty?: string | null;
  max_participants?: number | null;
  requirements?: string | null;
  meeting_point_name?: string | null;
  destination_name?: string | null;
  estimated_distance_km?: number | string | null;
  estimated_duration_min?: number | null;
  route_geojson?: unknown;
  waypoints_json?: unknown;
}

export function slugifyTitle(title: string): string {
  const base = title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return base || 'rodada';
}

export async function generateUniquePublicSlug(db: DbExecutor, title: string): Promise<string> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate = `${slugifyTitle(title)}-${randomBytes(3).toString('hex')}`;
    const existing = await db.query(
      `SELECT 1 FROM public_ride_listings WHERE slug = $1 LIMIT 1`,
      [candidate]
    );
    if (existing.rows.length === 0) return candidate;
  }
  throw new Error('NO_PUBLIC_SLUG_AVAILABLE');
}

/** Alias reales de los confirmados. Nunca correos, teléfonos ni posiciones. */
export async function getConfirmedParticipantAliases(
  pool: RlsDbExecutor,
  uid: string,
  routeId: string
): Promise<Array<{ alias: string }>> {
  return withUserDb(pool, uid, async (client) => {
    const res = await client.query(
      `SELECT coalesce(u.display_name, 'Biker') AS alias
         FROM club_route_rsvps r
         JOIN users u ON u.id = r.user_id
        WHERE r.route_id = $1
          AND r.status IN ('confirmed', 'en_route', 'home')
        ORDER BY r.responded_at NULLS LAST, u.display_name
        LIMIT 200`,
      [routeId]
    );
    return res.rows.map((row) => ({ alias: String(row.alias).slice(0, 80) }));
  });
}

/** Publica/actualiza la proyección. Si is_public=false, retira la fila pública. */
export async function upsertPublicRideListing(
  db: DbExecutor,
  route: PublicRideRouteRow,
  confirmedParticipants?: Array<{ alias: string }>
): Promise<void> {
  if (!route.is_public) {
    await db.query(`DELETE FROM public_ride_listings WHERE route_id = $1`, [route.id]);
    return;
  }

  const slug = route.public_slug || (await generateUniquePublicSlug(db, route.title));
  const participants = confirmedParticipants ?? await readListingParticipants(db, route.id);
  const groupRes = await db.query(
    `SELECT id, name, country_code, logo_url, facebook_url, instagram_url, whatsapp_group_url
       FROM groups WHERE id = $1 AND status <> 'deleted'`,
    [route.group_id]
  );
  const group = groupRes.rows[0];
  if (!group) {
    await db.query(`DELETE FROM public_ride_listings WHERE route_id = $1`, [route.id]);
    return;
  }
  const captainRes = await db.query(
    `SELECT coalesce(display_name, 'Capitán') AS alias FROM users WHERE id = $1`,
    [route.created_by]
  );
  const captainAlias = String(captainRes.rows[0]?.alias ?? 'Capitán').slice(0, 80);

  const stops = Array.isArray(route.waypoints_json) ? route.waypoints_json : [];
  await db.query(
    `INSERT INTO public_ride_listings (
       route_id, slug, club_id, club_name, country_code, club_logo_url, club_facebook_url,
       club_instagram_url, club_whatsapp_group_url, captain_alias, title, description,
       starts_at, ends_at, status, is_public, difficulty, max_participants, requirements,
       meeting_point_name, destination_name, estimated_distance_km, estimated_duration_min,
       route_geojson, stops_json, confirmed_participants, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, true,
       $16, $17, $18, $19, $20, $21, $22, $23::jsonb, $24::jsonb, $25::jsonb, now()
     )
     ON CONFLICT (route_id) DO UPDATE SET
       slug = EXCLUDED.slug,
       club_id = EXCLUDED.club_id, club_name = EXCLUDED.club_name,
       country_code = EXCLUDED.country_code,
       club_logo_url = EXCLUDED.club_logo_url, club_facebook_url = EXCLUDED.club_facebook_url,
       club_instagram_url = EXCLUDED.club_instagram_url,
       club_whatsapp_group_url = EXCLUDED.club_whatsapp_group_url,
       captain_alias = EXCLUDED.captain_alias, title = EXCLUDED.title,
       description = EXCLUDED.description, starts_at = EXCLUDED.starts_at,
       ends_at = EXCLUDED.ends_at, status = EXCLUDED.status, is_public = true,
       difficulty = EXCLUDED.difficulty, max_participants = EXCLUDED.max_participants,
       requirements = EXCLUDED.requirements, meeting_point_name = EXCLUDED.meeting_point_name,
       destination_name = EXCLUDED.destination_name,
       estimated_distance_km = EXCLUDED.estimated_distance_km,
       estimated_duration_min = EXCLUDED.estimated_duration_min,
       route_geojson = EXCLUDED.route_geojson, stops_json = EXCLUDED.stops_json,
       confirmed_participants = EXCLUDED.confirmed_participants, updated_at = now()`,
    [
      route.id,
      slug,
      group.id,
      String(group.name),
      group.country_code ?? null,
      group.logo_url ?? null,
      group.facebook_url ?? null,
      group.instagram_url ?? null,
      group.whatsapp_group_url ?? null,
      captainAlias,
      route.title,
      route.description ?? null,
      route.starts_at ?? null,
      route.ends_at ?? null,
      route.status,
      route.difficulty ?? null,
      route.max_participants ?? null,
      route.requirements ?? null,
      route.meeting_point_name ?? null,
      route.destination_name ?? null,
      route.estimated_distance_km ?? null,
      route.estimated_duration_min ?? null,
      JSON.stringify(route.route_geojson ?? null),
      JSON.stringify(stops),
      JSON.stringify(participants)
    ]
  );
}

async function readListingParticipants(db: DbExecutor, routeId: string) {
  const res = await db.query(
    `SELECT confirmed_participants FROM public_ride_listings WHERE route_id = $1`,
    [routeId]
  );
  const value = safeJson(res.rows[0]?.confirmed_participants);
  return Array.isArray(value) ? value : [];
}

export async function refreshPublicRideParticipants(
  db: DbExecutor,
  pool: RlsDbExecutor,
  uid: string,
  routeId: string
): Promise<void> {
  const listingRes = await db.query(
    `SELECT route_id FROM public_ride_listings WHERE route_id = $1 AND is_public = true`,
    [routeId]
  );
  if (listingRes.rows.length === 0) return;
  const aliases = await getConfirmedParticipantAliases(pool, uid, routeId);
  await db.query(
    `UPDATE public_ride_listings
        SET confirmed_participants = $2::jsonb, updated_at = now()
      WHERE route_id = $1 AND is_public = true`,
    [routeId, JSON.stringify(aliases)]
  );
}

function safeJson(value: unknown): unknown {
  if (value == null) return null;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value;
}

/** Proyección pública: lista blanca. No existe campo de teléfono, correo ni GPS en vivo. */
export function toPublicRideProjection(row: Row): PublicRideProjection {
  const geojson = safeJson(row.route_geojson);
  const stops = safeJson(row.stops_json);
  const participants = safeJson(row.confirmed_participants);
  const slug = String(row.slug ?? '');
  return {
    slug,
    title: String(row.title ?? ''),
    description: row.description == null ? null : String(row.description),
    startsAt: row.starts_at ?? null,
    endsAt: row.ends_at ?? null,
    status: String(row.status ?? ''),
    club: {
      name: String(row.club_name ?? ''),
      logoUrl: row.club_logo_url == null ? null : String(row.club_logo_url),
      facebookUrl: row.club_facebook_url == null ? null : String(row.club_facebook_url),
      instagramUrl: row.club_instagram_url == null ? null : String(row.club_instagram_url),
      whatsappGroupUrl: row.club_whatsapp_group_url == null ? null : String(row.club_whatsapp_group_url)
    },
    captain: { alias: String(row.captain_alias ?? '') },
    meetingPointName: row.meeting_point_name == null ? null : String(row.meeting_point_name),
    destinationName: row.destination_name == null ? null : String(row.destination_name),
    difficulty: row.difficulty == null ? null : String(row.difficulty),
    maxParticipants: row.max_participants == null ? null : Number(row.max_participants),
    requirements: row.requirements == null ? null : String(row.requirements),
    estimatedDistanceKm: row.estimated_distance_km == null ? null : Number(row.estimated_distance_km),
    estimatedDurationMin: row.estimated_duration_min == null ? null : Number(row.estimated_duration_min),
    routeGeojson: geojson,
    stops: Array.isArray(stops) ? stops : [],
    confirmedParticipants: Array.isArray(participants) ? participants : [],
    joinPath: `/rodadas/${encodeURIComponent(slug)}/join`
  };
}

export function toPublicRideCard(row: Row): PublicRideCard {
  const slug = String(row.slug ?? '');
  return {
    slug,
    title: String(row.title ?? ''),
    startsAt: row.starts_at ?? null,
    clubName: String(row.club_name ?? ''),
    countryCode: row.country_code ? String(row.country_code).trim().toUpperCase() : null,
    meetingPointName: row.meeting_point_name == null ? null : String(row.meeting_point_name),
    destinationName: row.destination_name == null ? null : String(row.destination_name),
    estimatedDistanceKm: row.estimated_distance_km == null ? null : Number(row.estimated_distance_km),
    url: `/rodadas/${encodeURIComponent(slug)}`
  };
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** JSON seguro para <script>: evita cerrar la etiqueta y separadores de línea UTF-8. */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
}
