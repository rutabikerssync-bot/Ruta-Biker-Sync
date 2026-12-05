import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { DbExecutor } from '../src/db/pool.js';

describe('POST /v1/rides/:id/telemetry-summary', () => {
  it('acepta rodadas en solitario y convoy, deduplica por eventId y evita doble conteo PERSONAL_KM + MESH_KM', async () => {
    const seenEventIds = new Set<string>();
    let totalKmApplied = 0;
    let totalXpApplied = 0;

    const db: DbExecutor = {
      async query(sql: string, params?: unknown[]) {
        if (sql.includes('INSERT INTO ride_telemetry_events')) {
          const eventId = String(params?.[0] ?? '');
          if (seenEventIds.has(eventId)) {
            return { rows: [], command: 'INSERT', rowCount: 0, oid: 0, fields: [] };
          }
          seenEventIds.add(eventId);
          return { rows: [{ event_id: eventId }], command: 'INSERT', rowCount: 1, oid: 0, fields: [] };
        }
        if (sql.includes('INSERT INTO rank_progress')) {
          totalKmApplied += Number(params?.[1] ?? 0);
          totalXpApplied += Number(params?.[2] ?? 0);
          return { rows: [], command: 'INSERT', rowCount: 1, oid: 0, fields: [] };
        }
        return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] };
      },
      async end() {}
    };

    const app = await buildApp({ db });
    await app.ready();
    try {
      const uid = '11111111-1111-4111-8111-111111111111';

      // Sin sesión -> 401
      const unauth = await app.inject({
        method: 'POST',
        url: '/v1/rides/solo-ride-001/telemetry-summary',
        payload: { events: [{ eventId: 'e1', eventType: 'PERSONAL_KM', value: 1000 }] }
      });
      expect(unauth.statusCode).toBe(401);

      // Rodada solitario + convoy: PERSONAL_KM suma 5.2 km, MESH_KM solo audita (0 km extra)
      const res1 = await app.inject({
        method: 'POST',
        url: '/v1/rides/solo-ride-001/telemetry-summary',
        headers: { 'x-user-id': uid },
        payload: {
          rideId: 'solo-ride-001',
          events: [
            { eventId: 'ev-personal-1', eventType: 'PERSONAL_KM', value: 5200 },
            { eventId: 'ev-mesh-1', eventType: 'MESH_KM', value: 2000 }
          ],
          xpEarned: 10
        }
      });
      expect(res1.statusCode).toBe(200);
      expect(res1.json()).toMatchObject({
        ok: true,
        rideId: 'solo-ride-001',
        accepted: 2,
        duplicated: 0,
        totalKmDelta: 5.2,
        xpDelta: 10
      });
      expect(totalKmApplied).toBeCloseTo(5.2, 3);
      expect(totalXpApplied).toBe(10);

      // Reintento con mismos eventId -> idempotente, no vuelve a sumar
      const resDup = await app.inject({
        method: 'POST',
        url: '/v1/rides/solo-ride-001/telemetry-summary',
        headers: { 'x-user-id': uid },
        payload: {
          rideId: 'solo-ride-001',
          events: [{ eventId: 'ev-personal-1', eventType: 'PERSONAL_KM', value: 5200 }],
          xpEarned: 10
        }
      });
      expect(resDup.statusCode).toBe(200);
      expect(resDup.json()).toMatchObject({
        ok: true,
        accepted: 0,
        duplicated: 1,
        totalKmDelta: 0,
        xpDelta: 0
      });
      expect(totalKmApplied).toBeCloseTo(5.2, 3);
    } finally {
      await app.close();
    }
  });
});
