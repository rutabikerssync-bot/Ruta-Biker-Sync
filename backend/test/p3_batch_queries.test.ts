import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { DbExecutor } from '../src/db/pool.js';
import { FcmService } from '../src/lib/fcm.js';
import { listVisibleDecisionsForUser } from '../src/lib/clubDecisions.js';
import {
  awardBadgesBatch,
  badgeCodesForProgress,
  batchMarkCountedParticipants,
  batchReadRankProgress,
  batchUpdateParticipantTelemetry,
  batchUpsertRankProgress
} from '../src/lib/rideCloseBatches.js';

interface QueryCall {
  sql: string;
  values?: unknown[];
}

function countingDb(
  respond: (call: QueryCall, index: number) => Record<string, unknown>[]
): { db: DbExecutor; calls: QueryCall[] } {
  const calls: QueryCall[] = [];
  const db: DbExecutor = {
    query: async (sql, values) => {
      const call = { sql, values };
      calls.push(call);
      return {
        rows: respond(call, calls.length - 1),
        rowCount: 0,
        command: '',
        oid: 0,
        fields: []
      } as any;
    },
    end: async () => undefined
  };
  return { db, calls };
}

describe('P3 — batches N+1 (N consultas -> 1)', () => {
  const fcm = new FcmService();

  it('fcm.ts: tokens de N usuarios en una sola consulta', async () => {
    const userIds = Array.from({ length: 6 }, () => randomUUID());
    const rows = userIds.map((userId, i) => ({ user_id: userId, token: `token-${i}` }));
    const { db, calls } = countingDb(() => rows);

    const result = await fcm.getActiveTokensByUsers(db, [...userIds, userIds[0]]);

    expect(result).toHaveLength(6);
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toContain('unnest($1::uuid[])');
    expect((calls[0].values?.[0] as string[])).toHaveLength(6);
  });

  it('fcm.ts: tokens sin consentimiento también en una sola consulta', async () => {
    const userIds = Array.from({ length: 5 }, () => randomUUID());
    const { db, calls } = countingDb(() =>
      userIds.map((userId) => ({ user_id: userId, token: `sos-${userId}` }))
    );

    const result = await fcm.getTokensByUsers(db, userIds);

    expect(result).toHaveLength(5);
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toContain('t.user_id = ANY($1::uuid[])');
  });

  it('fcm.ts: getActiveTokensForUser delega en el lote (1 consulta)', async () => {
    const userId = randomUUID();
    const { db, calls } = countingDb(() => [{ user_id: userId, token: 'single-token' }]);

    expect(await fcm.getActiveTokensForUser(db, userId)).toEqual(['single-token']);
    expect(calls).toHaveLength(1);
  });

  it('clubDecisions.ts: N decisiones resuelven sin consultas por decisión', async () => {
    const decisionIds = Array.from({ length: 5 }, () => randomUUID());
    const { db, calls } = countingDb((call) => {
      if (call.sql.includes('WITH visible AS')) {
        return decisionIds.map((id, i) => ({
          id,
          group_id: randomUUID(),
          title: `Decisión ${i}`,
          description: '',
          category: 'general',
          options: ['A', 'B'],
          allowed_audiences: ['FULL_MEMBERS'],
          min_quorum_percent: 50,
          state: 'closed',
          created_at: new Date(Date.now() - i * 1000),
          closes_at: new Date(),
          closed_at: new Date(),
          has_voted: false,
          total_votes: 4,
          eligible_count: 5,
          tallies: [
            { option_index: 0, votes_count: 3 },
            { option_index: 1, votes_count: 1 }
          ]
        }));
      }
      if (call.sql.includes('status_kind')) return [{ status_kind: 'full' }];
      return [];
    });

    const items = await listVisibleDecisionsForUser(db, randomUUID(), randomUUID());

    expect(items).toHaveLength(5);
    expect(items[0].totalVotes).toBe(4);
    expect(items[0].eligibleCount).toBe(5);
    expect(items[0].tallies).toEqual([3, 1]);
    expect(items[0].winningOptionIndex).toBe(0);
    // 3 consultas fijas de audiencias + 1 consulta única de decisiones.
    // Antes: 3 + 3 por decisión = 18 consultas.
    expect(calls).toHaveLength(4);
    expect(calls.filter((c) => c.sql.includes('club_decision_tallies'))).toHaveLength(1);
  });

  it('cierre de rodada: telemetría de N participantes en 1 consulta', async () => {
    const participants = Array.from({ length: 8 }, () => ({
      userId: randomUUID(),
      hasMeshContact: true,
      presencePct: 90
    }));
    const { db, calls } = countingDb(() => []);

    await batchUpdateParticipantTelemetry(db, randomUUID(), participants);

    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toContain('unnest($1::uuid[], $2::boolean[], $3::numeric[])');
    expect((calls[0].values?.[0] as string[])).toHaveLength(8);
  });

  it('cierre de rodada: tope diario y conteo en 2 consultas, con el motivo R6.6', async () => {
    const rideId = randomUUID();
    const blocked = randomUUID();
    const candidates = Array.from({ length: 6 }, () => ({ userId: randomUUID() }));
    candidates[0].userId = blocked;
    const { db, calls } = countingDb((call) => {
      if (call.sql.includes('GROUP BY rp.user_id')) return [{ user_id: blocked, counted: 3 }];
      return candidates
        .filter((c) => c.userId !== blocked)
        .map((c) => ({ user_id: c.userId }));
    });

    const result = await batchMarkCountedParticipants(
      db,
      rideId,
      '2026-10-24T15:00:00.000Z',
      candidates
    );

    expect(calls).toHaveLength(2);
    expect(result.counted).toHaveLength(5);
    expect(result.skipped).toEqual([
      {
        userId: blocked,
        reason: `R6.6: El usuario ${blocked} ya alcanzó el máximo de 3 rodadas válidas en el día 2026-10-24`
      }
    ]);
  });

  it('cierre de rodada: rank_progress se lee y se escribe en 1 consulta cada una', async () => {
    const userIds = Array.from({ length: 7 }, () => randomUUID());
    const readDb = countingDb(() =>
      userIds.map((userId) => ({
        user_id: userId,
        valid_rides: 2,
        total_km: 30,
        streak_months: 2,
        last_ride_month: '2026-09'
      }))
    );
    const progress = await batchReadRankProgress(readDb.db, userIds);
    expect(readDb.calls).toHaveLength(1);
    expect(progress.size).toBe(7);

    const writeDb = countingDb(() => []);
    await batchUpsertRankProgress(
      writeDb.db,
      25,
      userIds.map((userId) => ({
        userId,
        streakMonths: 3,
        lastRideMonth: '2026-10',
        earnedXp: 15
      }))
    );
    expect(writeDb.calls).toHaveLength(1);
    expect((writeDb.calls[0].values?.[0] as string[])).toHaveLength(7);
  });

  it('cierre de rodada: badges de N usuarios en 1 consulta', async () => {
    const users = Array.from({ length: 6 }, () => ({
      userId: randomUUID(),
      totalKm: 120,
      validRides: 3,
      streakMonths: 3,
      ride: { started_at_night: true, rained: true, offline_minutes: 40, elevation_gain_m: 600 }
    }));
    const { db, calls } = countingDb(() => []);

    await awardBadgesBatch(db, users);

    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toContain('unnest($1::uuid[], $2::text[], $3::uuid[])');
    expect((calls[0].values?.[2] as string[]).length).toBeGreaterThanOrEqual(users.length * 6);

    const codes = badgeCodesForProgress(users[0]);
    expect(codes).toContain('km_100_caminante');
    expect(codes).toContain('exp_primera_rodada');
    expect(codes).toContain('streak_3_meses');
    expect(codes).toContain('exp_rodada_nocturna');
    expect(codes).toContain('exp_sin_cobertura');
  });
});
