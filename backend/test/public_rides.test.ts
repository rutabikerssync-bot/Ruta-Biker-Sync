import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createPgPool, readInitMigrationSql, type DbExecutor } from '../src/db/pool.js';

function resolveTestDatabaseUrl(): string | undefined {
  if (process.env.PG_TEST_URL || process.env.DATABASE_URL) {
    return process.env.PG_TEST_URL ?? process.env.DATABASE_URL;
  }
  for (const filename of ['.env', '.env.example']) {
    const filePath = join(process.cwd(), filename);
    if (existsSync(filePath)) {
      const content = readFileSync(filePath, 'utf8');
      const pgTestMatch = content.match(/^PG_TEST_URL=(.+)$/m);
      if (pgTestMatch?.[1]) return pgTestMatch[1].trim();
      const dbUrlMatch = content.match(/^DATABASE_URL=(.+)$/m);
      if (dbUrlMatch?.[1]) return dbUrlMatch[1].trim();
    }
  }
  return undefined;
}

describe('Rodadas Abiertas: cartelera, detalle, privacidad y solicitudes', () => {
  let app: FastifyInstance;
  let db: DbExecutor;

  const captainId = randomUUID();
  const memberId = randomUUID();
  const outsiderId = randomUUID();
  const groupId = randomUUID();
  let publicSlug = '';
  let privateSlug = '';
  let publicRouteId = '';
  let joinRequestId = '';

  const futureStartsAt = () => new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();

  beforeAll(async () => {
    db = createPgPool(resolveTestDatabaseUrl());
    await db.query('SELECT 1');
    await db.query(readInitMigrationSql());
    await db.query(`
      TRUNCATE TABLE
        public_ride_join_requests, public_ride_listings, club_route_rsvps, club_routes,
        refresh_tokens, rate_limit_events, ephemeral_telemetry, imitation_reports,
        play_events, ride_mesh_metrics, leader_vote_ballots, leader_votes,
        moderation_reports, consents, emergency_access_log, badges, rank_progress,
        ride_participants, ride_groups, rides, group_transfers, invitations,
        memberships, group_leaders, groups, subscriptions, users
      RESTART IDENTITY CASCADE
    `);
    await db.query(
      `INSERT INTO users (id, email, country_code, account_type, display_name)
       VALUES ($1, $2, 'VE', 'leader', 'Capitán Público'),
              ($3, $4, 'VE', 'member', 'AliasMiembro'),
              ($5, $6, 'VE', 'member', 'Foráneo')`,
      [
        captainId, `pr-cap-${captainId}@rbs.test`,
        memberId, `pr-mem-${memberId}@rbs.test`,
        outsiderId, `pr-out-${outsiderId}@rbs.test`
      ]
    );
    await db.query(
      `INSERT INTO groups (id, country_code, name, name_normalized, logo_phash, principal_leader)
       VALUES ($1, 'VE', 'Club Rodadas Abiertas', 'clubrodadasabiertas',
               decode('0000000000000000', 'hex'), $2)`,
      [groupId, captainId]
    );
    await db.query(
      `INSERT INTO group_leaders (group_id, user_id, is_principal) VALUES ($1, $2, true)`,
      [groupId, captainId]
    );
    await db.query(
      `INSERT INTO memberships (id, group_id, user_id, status_kind, invite_state, accepted_at)
       VALUES ($1, $2, $3, 'full', 'accepted', now())`,
      [randomUUID(), groupId, memberId]
    );
    await db.query(
      `UPDATE groups
          SET facebook_url = 'https://facebook.com/clubabierto',
              instagram_url = 'https://instagram.com/clubabierto',
              whatsapp_group_url = 'https://chat.whatsapp.com/clubabierto'
        WHERE id = $1`,
      [groupId]
    );
    app = await buildApp({ db, logger: false });
  });

  afterAll(async () => {
    await app.close();
    await db.end();
  });

  it('el capitán crea una rodada pública con slug, redes y proyección sin secretos', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/v1/groups/${groupId}/routes`,
      headers: { 'x-user-id': captainId },
      payload: {
        title: 'Rodada pública de prueba',
        description: 'Salida abierta a nuevos bikers',
        startsAt: futureStartsAt(),
        isPublic: true,
        difficulty: 'media',
        maxParticipants: 20,
        requirements: 'Casco y chaleco',
        meetingPointName: 'Plaza Bolívar',
        destinationName: 'Mirador del Ávila',
        estimatedDistanceKm: 42.5,
        estimatedDurationMin: 180,
        waypoints: [
          { lat: 10.48, lon: -66.9, name: 'Salida' },
          { lat: 10.51, lon: -66.86, name: 'Parada 1' },
          { lat: 10.54, lon: -66.82, name: 'Destino' }
        ],
        routeGeojson: {
          type: 'FeatureCollection',
          features: [{
            type: 'Feature',
            properties: {},
            geometry: {
              type: 'LineString',
              coordinates: [[-66.9, 10.48], [-66.86, 10.51], [-66.82, 10.54]]
            }
          }]
        }
      }
    });
    expect(res.statusCode).toBe(201);
    const route = res.json().route;
    expect(route.is_public).toBe(true);
    expect(route.public_slug).toMatch(/^rodada-publica-de-prueba-[0-9a-f]{6}$/);
    expect(res.json().publicUrl).toBe(`/rodadas/${route.public_slug}`);
    publicSlug = route.public_slug;
    publicRouteId = route.id;

    const listing = await db.query(
      `SELECT slug, club_name, club_facebook_url, club_instagram_url, club_whatsapp_group_url,
              captain_alias, difficulty, meeting_point_name, destination_name,
              route_geojson, stops_json, confirmed_participants
         FROM public_ride_listings WHERE route_id = $1`,
      [route.id]
    );
    expect(listing.rows).toHaveLength(1);
    const row = listing.rows[0];
    expect(row.slug).toBe(publicSlug);
    expect(row.club_name).toBe('Club Rodadas Abiertas');
    expect(row.club_facebook_url).toBe('https://facebook.com/clubabierto');
    expect(row.captain_alias).toBe('Capitán Público');
    expect(row.meeting_point_name).toBe('Plaza Bolívar');
    expect(JSON.stringify(row)).not.toContain('manifest_ride_secret_key_hex');
    expect(JSON.stringify(row)).not.toContain('@rbs.test');
  });

  it('una rodada privada no aparece en la cartelera ni en la proyección', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/v1/groups/${groupId}/routes`,
      headers: { 'x-user-id': captainId },
      payload: { title: 'Rodada privada de prueba', startsAt: futureStartsAt(), isPublic: false }
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().route.is_public).toBe(false);
    expect(res.json().publicUrl).toBeNull();
    privateSlug = res.json().route.public_slug ?? '';

    const board = await app.inject({ method: 'GET', url: '/rodadas?format=json' });
    expect(board.statusCode).toBe(200);
    expect(board.json().rides.map((r: any) => r.slug)).toContain(publicSlug);
    expect(board.json().rides.map((r: any) => r.slug)).not.toContain(privateSlug);

    const detail = await app.inject({ method: 'GET', url: `/rodadas/${privateSlug}?format=json` });
    expect(detail.statusCode).toBe(404);
  });

  it('GET /rodadas/:slug devuelve HTML con SEO, mapa y redes, sin GPS en vivo ni contacto', async () => {
    const res = await app.inject({ method: 'GET', url: `/rodadas/${publicSlug}` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    const html = res.body;
    expect(html).toContain('<meta property="og:title"');
    expect(html).toContain(`<link rel="canonical" href="https://ruta-biker-sync.onrender.com/rodadas/${publicSlug}">`);
    expect(html).toContain('id="rideMap"');
    expect(html).toContain('/js/rodada.js');
    expect(html).toContain('https://facebook.com/clubabierto');
    expect(html).toContain('Capitán Público');
    expect(html).toContain('Plaza Bolívar');
    expect(html).not.toContain('@rbs.test');
    expect(html).not.toMatch(/mailto:/i);
    expect(html).not.toMatch(/tel:/i);
    expect(html).not.toMatch(/\+\d{6,}/);
    expect(html).not.toContain('manifest_ride_secret_key_hex');
    expect(html).not.toContain('geolocation');
  });

  it('la proyección JSON es una lista blanca sin campos sensibles', async () => {
    const res = await app.inject({ method: 'GET', url: `/rodadas/${publicSlug}?format=json` });
    expect(res.statusCode).toBe(200);
    const ride = res.json().ride;
    expect(ride.club.facebookUrl).toBe('https://facebook.com/clubabierto');
    expect(ride.captain.alias).toBe('Capitán Público');
    expect(ride.stops).toHaveLength(3);
    expect(ride.confirmedParticipants).toEqual([]);
    for (const forbidden of ['email', 'phone', 'telefono', 'latitude', 'longitude', 'secret']) {
      expect(JSON.stringify(ride).toLowerCase()).not.toContain(forbidden);
    }
  });

  it('un biker externo envía solicitud en pending y el capitán la aprueba', async () => {
    const missingConsent = await app.inject({
      method: 'POST',
      url: `/rodadas/${publicSlug}/join`,
      payload: {
        riderName: 'Sin Consentimiento',
        contactChannel: '@sinconsent'
      }
    });
    expect(missingConsent.statusCode).toBe(400);

    const offensive = await app.inject({
      method: 'POST',
      url: `/rodadas/${publicSlug}/join`,
      payload: {
        riderName: 'te voy a matar',
        contactChannel: '@bad',
        acceptTerms: true,
        isAdultConfirmed: true
      }
    });
    expect(offensive.statusCode).toBe(400);
    expect(offensive.json().error).toBe('OBJECTIONABLE_CONTENT');

    const res = await app.inject({
      method: 'POST',
      url: `/rodadas/${publicSlug}/join`,
      payload: {
        riderName: 'Nuevo Biker',
        bikeModel: 'Yamaha MT-09',
        contactChannel: '@nuevobiker',
        acceptTerms: true,
        isAdultConfirmed: true
      }
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ success: true, status: 'pending' });

    const requests = await app.inject({
      method: 'GET',
      url: '/v1/public-rides/join-requests',
      headers: { 'x-user-id': captainId }
    });
    expect(requests.statusCode).toBe(200);
    const request = requests.json().requests.find((r: any) => r.rider_name === 'Nuevo Biker');
    expect(request).toBeTruthy();
    expect(request.status).toBe('pending');
    joinRequestId = request.id;

    const duplicate = await app.inject({
      method: 'POST',
      url: `/rodadas/${publicSlug}/join`,
      payload: {
        riderName: 'Otro Biker',
        contactChannel: '@nuevobiker',
        acceptTerms: true,
        isAdultConfirmed: true
      }
    });
    expect(duplicate.statusCode).toBe(200);
    expect(duplicate.json().status).toBe('pending');

    const outsiderRequests = await app.inject({
      method: 'GET',
      url: '/v1/public-rides/join-requests',
      headers: { 'x-user-id': outsiderId }
    });
    expect(outsiderRequests.statusCode).toBe(200);
    expect(outsiderRequests.json().requests).toEqual([]);

    const approved = await app.inject({
      method: 'POST',
      url: `/v1/public-rides/join-requests/${joinRequestId}/review`,
      headers: { 'x-user-id': captainId },
      payload: { decision: 'approved' }
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().request.status).toBe('approved');
  });

  it('un RSVP confirmado actualiza los alias de la proyección pública', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/v1/routes/${publicRouteId}/rsvp`,
      headers: { 'x-user-id': memberId },
      payload: { status: 'confirmed' }
    });
    expect(res.statusCode).toBe(201);
    const detail = await app.inject({ method: 'GET', url: `/rodadas/${publicSlug}?format=json` });
    expect(detail.json().ride.confirmedParticipants).toEqual([{ alias: 'AliasMiembro' }]);
  });

  it('al despublicar una ruta desaparece de la cartelera', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: `/v1/routes/${publicRouteId}`,
      headers: { 'x-user-id': captainId },
      payload: { isPublic: false }
    });
    expect(res.statusCode).toBe(200);
    const board = await app.inject({ method: 'GET', url: '/rodadas?format=json' });
    expect(board.json().rides.map((r: any) => r.slug)).not.toContain(publicSlug);
    const detail = await app.inject({ method: 'GET', url: `/rodadas/${publicSlug}?format=json` });
    expect(detail.statusCode).toBe(404);
  });

  it('recursos estáticos del mapa y sitemap están publicados', () => {
    const publicDir = join(process.cwd(), 'public');
    const css = readFileSync(join(publicDir, 'css', 'rodadas.css'), 'utf8');
    const js = readFileSync(join(publicDir, 'js', 'rodada.js'), 'utf8');
    const sitemap = readFileSync(join(publicDir, 'sitemap.xml'), 'utf8');
    expect(css).toContain('.ride-map');
    expect(js).toContain('maplibre-gl');
    expect(js).toContain('tiles.openfreemap.org');
    expect(js.toLowerCase()).not.toContain('geolocation');
    expect(sitemap).toContain('https://ruta-biker-sync.onrender.com/rodadas');
  });

  it('filtra la cartelera /rodadas por country_code', async () => {
    const republish = await app.inject({
      method: 'PATCH',
      url: `/v1/routes/${publicRouteId}`,
      headers: { 'x-user-id': captainId },
      payload: { isPublic: true }
    });
    expect(republish.statusCode).toBe(200);

    const veRes = await app.inject({ method: 'GET', url: '/rodadas?format=json&country=VE' });
    expect(veRes.statusCode).toBe(200);
    const veJson = veRes.json();
    expect(veJson.selectedCountry).toBe('VE');
    expect(veJson.countries).toContain('VE');
    expect(veJson.rides.some((r: any) => r.slug === publicSlug)).toBe(true);

    const coRes = await app.inject({ method: 'GET', url: '/rodadas?format=json&country=CO' });
    expect(coRes.statusCode).toBe(200);
    const coJson = coRes.json();
    expect(coJson.selectedCountry).toBe('CO');
    expect(coJson.rides.some((r: any) => r.slug === publicSlug)).toBe(false);
  });

  it('aplica CSP estricta en web y bloquea fuerza bruta en /v1/admin', async () => {
    const board = await app.inject({ method: 'GET', url: '/rodadas' });
    expect(board.statusCode).toBe(200);
    expect(board.headers['content-security-policy']).toContain("object-src 'none'");
    expect(board.headers['content-security-policy']).toContain('tiles.openfreemap.org');

    for (let i = 0; i < 5; i++) {
      const fail = await app.inject({
        method: 'GET',
        url: '/v1/admin/analytics/overview',
        headers: { 'x-admin-key': 'clave-incorrecta' }
      });
      expect(fail.statusCode).toBe(401);
    }
    const blocked = await app.inject({
      method: 'GET',
      url: '/v1/admin/analytics/overview',
      headers: { 'x-admin-key': 'clave-incorrecta' }
    });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error).toBe('ADMIN_RATE_LIMITED');

    const underage = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: {
        email: 'menor@rbs.test',
        acceptedTermsAndConvivencia: true,
        isAdultConfirmed: false
      }
    });
    expect(underage.statusCode).toBe(403);
    expect(underage.json().error).toBe('UNDERAGE_USER_BLOCKED');
  });
});
