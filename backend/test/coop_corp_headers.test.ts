import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import type { DbExecutor } from '../src/db/pool.js';

describe('Cabeceras de aislamiento COOP y CORP (Ítem 6/7: 1b-2)', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const db: DbExecutor = {
      async query(sql: string) {
        if (sql.includes('FROM public_ride_listings')) {
          return {
            rows: [
              {
                id: '22222222-2222-4222-8222-222222222222',
                slug: 'rodada-prueba-coop',
                title: 'Rodada Prueba COOP CORP',
                description: 'Prueba de mapa MapLibre con COOP/CORP',
                status: 'scheduled',
                scheduled_at: '2026-12-20T14:00:00.000Z',
                meeting_point: 'CDMX',
                destination: 'Cuernavaca',
                meeting_lat: 19.4326,
                meeting_lng: -99.1332,
                destination_lat: 18.9242,
                destination_lng: -99.2216,
                distance_km: 85,
                difficulty: 'moderate',
                is_public: true,
                club_name: 'Club Prueba',
                city: 'CDMX',
                country_code: 'MX',
                route_geojson: {
                  type: 'Feature',
                  geometry: {
                    type: 'LineString',
                    coordinates: [
                      [-99.1332, 19.4326],
                      [-99.2216, 18.9242]
                    ]
                  },
                  properties: {}
                },
                participant_count: 5
              }
            ],
            command: 'SELECT',
            rowCount: 1,
            oid: 0,
            fields: []
          };
        }
        return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] };
      },
      async end() {}
    };
    app = await buildApp({ db, env: { NODE_ENV: 'test', ADMIN_API_KEY: 'test-coop-key-2026' } });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('envía COOP same-origin y CORP same-origin (sin COEP) en /, /soporte, /soportAdminrbs, /rodadas y /rodadas/:slug', async () => {
    const routes = ['/', '/soporte', '/soportAdminrbs', '/rodadas', '/rodadas/rodada-prueba-coop'];

    for (const url of routes) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, `${url} debe responder 200`).toBe(200);
      expect(res.headers['cross-origin-opener-policy'], `COOP en ${url}`).toBe('same-origin');
      expect(res.headers['cross-origin-resource-policy'], `CORP en ${url}`).toBe('same-origin');
      expect(res.headers['cross-origin-embedder-policy'], `COEP ausente en ${url}`).toBeUndefined();
    }
  });
});
