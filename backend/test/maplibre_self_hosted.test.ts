import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import type { DbExecutor } from '../src/db/pool.js';

const backendRoot = fileURLToPath(new URL('..', import.meta.url));

describe('MapLibre self-hosted desde same-origin (Commit 8)', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    // Opción A: garantiza que public/vendor/maplibre exista incluso en un checkout limpio antes de npm run build
    try {
      execFileSync(process.execPath, [path.join(backendRoot, 'scripts', 'copy-public.mjs')], {
        cwd: backendRoot,
        stdio: 'pipe'
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`copy-public.mjs falló; ¿está maplibre-gl en devDependencies? Ejecuta npm ci (${detail})`);
    }

    const db: DbExecutor = {
      async query(sql: string) {
        if (sql.includes('FROM public_ride_listings')) {
          return {
            rows: [
              {
                id: '22222222-2222-4222-8222-222222222222',
                slug: 'rodada-prueba-coop',
                title: 'Rodada Prueba MapLibre',
                description: 'Prueba',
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
    app = await buildApp({ db, env: { NODE_ENV: 'test', ADMIN_API_KEY: 'test-maplibre-key-2026' } });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('T1: rodada.js importa MapLibre desde /vendor/maplibre/maplibre-gl.mjs sin unpkg ni setWorkerUrl externo', () => {
    const js = readFileSync(path.join(backendRoot, 'public', 'js', 'rodada.js'), 'utf8');
    expect(js).toContain("'/vendor/maplibre/maplibre-gl.mjs'");
    expect(js).not.toContain('unpkg.com');
    expect(js).not.toMatch(/setWorkerUrl\s*\([^)]*unpkg/i);
  });

  it('T2: publicRidesPage.ts enlaza /vendor/maplibre/maplibre-gl.css sin unpkg', () => {
    const pageSrc = readFileSync(path.join(backendRoot, 'src', 'lib', 'publicRidesPage.ts'), 'utf8');
    expect(pageSrc).toContain('/vendor/maplibre/maplibre-gl.css');
    expect(pageSrc).not.toContain('unpkg.com');
  });

  it('T3: sirve con 200 maplibre-gl.mjs, maplibre-gl-worker.mjs y maplibre-gl.css en /vendor/maplibre/*', async () => {
    for (const asset of [
      '/vendor/maplibre/maplibre-gl.mjs',
      '/vendor/maplibre/maplibre-gl-worker.mjs',
      '/vendor/maplibre/maplibre-gl.css'
    ]) {
      const res = await app.inject({ method: 'GET', url: asset });
      expect(res.statusCode, `${asset} debe devolver 200`).toBe(200);
    }
  });

  it('T4: CSP en /rodadas/:slug mantiene worker-src self/blob y elimina unpkg.com de script-src, style-src y connect-src', async () => {
    const res = await app.inject({ method: 'GET', url: '/rodadas/rodada-prueba-coop' });
    expect(res.statusCode).toBe(200);
    const csp = String(res.headers['content-security-policy'] ?? '');
    expect(csp).toContain("worker-src 'self' blob:");
    expect(csp).not.toContain('unpkg.com');
  });
});
