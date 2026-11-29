import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createPgPool, readInitMigrationSql, type DbExecutor } from '../src/db/pool.js';
import {
  encodeKeysetCursor,
  listLimitOf,
  parseKeysetCursor,
  parseListLimit,
  parseListOffset
} from '../src/lib/pagination.js';
import { listAdminGroups, listEscalatedReports } from '../src/lib/admin.js';
import { listVisibleDecisionsForUser } from '../src/lib/clubDecisions.js';

function fakeDb(
  respond: (call: { sql: string; values?: unknown[] }) => Record<string, unknown>[] = () => []
): { db: DbExecutor; calls: Array<{ sql: string; values?: unknown[] }> } {
  const calls: Array<{ sql: string; values?: unknown[] }> = [];
  return {
    calls,
    db: {
      query: async (sql, values) => {
        const call = { sql, values };
        calls.push(call);
        const rows = respond(call);
        return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] } as any;
      },
      end: async () => undefined
    }
  };
}

describe('P4 — límites acotados y keyset (listas -> página de 50/200)', () => {
  it('parseListLimit: default 50, mínimo 1, máximo 200 y NaN', () => {
    expect(parseListLimit(undefined)).toBe(50);
    expect(parseListLimit('abc')).toBe(50);
    expect(parseListLimit('0')).toBe(1);
    expect(parseListLimit('-7')).toBe(1);
    expect(parseListLimit('37')).toBe(37);
    expect(parseListLimit('9999')).toBe(200);
    expect(parseListLimit(500)).toBe(200);
  });

  it('parseListOffset nunca es negativo y listLimitOf lee la query', () => {
    expect(parseListOffset(undefined)).toBe(0);
    expect(parseListOffset('-4')).toBe(0);
    expect(parseListOffset('12')).toBe(12);
    expect(listLimitOf({ query: { limit: '900' } })).toBe(200);
    expect(listLimitOf({})).toBe(50);
  });

  it('cursor keyset: roundtrip y rechazo de cursos inválidos', () => {
    const stamp = '2026-10-24T15:00:00.000Z';
    const id = randomUUID();
    const cursor = encodeKeysetCursor([true, stamp, id]);
    expect(parseKeysetCursor(cursor)).toEqual([true, stamp, id]);
    expect(parseKeysetCursor('!!no-es-json!!')).toBeNull();
    expect(parseKeysetCursor(encodeKeysetCursor([{ bad: true }]))).toBeNull();
  });

  it('admin.ts: el límite de cliente nunca supera 200', async () => {
    const groupsDb = fakeDb();
    await listAdminGroups(groupsDb.db, { limit: 99999, offset: 0 });
    const groupParams =
      groupsDb.calls.find((c) => c.sql.includes('ORDER BY g.created_at DESC'))?.values ?? [];
    expect(groupParams[groupParams.length - 2]).toBe(200);

    const reportsDb = fakeDb();
    await listEscalatedReports(reportsDb.db, 99999);
    expect(reportsDb.calls[0].values).toEqual([200]);
  });

  it('clubDecisions.ts: limit acota la consulta única de decisiones', async () => {
    const decisionId = randomUUID();
    const decisionRow = {
      id: decisionId,
      group_id: randomUUID(),
      title: 'Decisión',
      description: '',
      category: 'general',
      options: ['A', 'B'],
      allowed_audiences: ['FULL_MEMBERS'],
      min_quorum_percent: 50,
      state: 'open',
      created_at: new Date(),
      closes_at: new Date(),
      closed_at: null,
      has_voted: false,
      total_votes: 0,
      eligible_count: 3,
      tallies: []
    };
    const { db, calls } = fakeDb((call) => {
      if (call.sql.includes('WITH visible AS')) return [decisionRow];
      if (call.sql.includes('status_kind')) return [{ status_kind: 'full' }];
      if (call.sql.includes('is_principal')) return [{ is_principal: false }];
      if (call.sql.includes('principal_leader')) return [{ principal_leader: randomUUID() }];
      return [];
    });

    const items = await listVisibleDecisionsForUser(db, randomUUID(), randomUUID(), 1);

    expect(items).toHaveLength(1);
    const decisionCall = calls.find((c) => c.sql.includes('WITH visible AS'));
    expect(decisionCall?.sql).toContain('LIMIT $4');
    expect(decisionCall?.values?.[3]).toBe(1);
  });

  describe('keyset HTTP (PostgreSQL real)', () => {
    let app: FastifyInstance;
    let pool: ReturnType<typeof createPgPool>;
    let db: DbExecutor;
    const leaderId = randomUUID();
    const groupId = randomUUID();
    let routeId = '';
    const memberIds = Array.from({ length: 5 }, () => randomUUID());

    beforeAll(async () => {
      pool = createPgPool(
        process.env.PG_TEST_URL || 'postgres://rbs:rbs_dev_password@localhost:5433/rbs_test'
      );
      await pool.query('SELECT 1');
      db = pool;
      await db.query(readInitMigrationSql());
      await db.query(`
        TRUNCATE TABLE
          club_route_rsvps, club_routes, refresh_tokens, rate_limit_events,
          invitations, memberships, group_leaders, groups, users
        RESTART IDENTITY CASCADE
      `);
      await db.query(
        `INSERT INTO users (id, email, country_code, account_type, display_name)
         SELECT $1, 'p4-leader@rbs.test', 'VE', 'leader', 'Lider P4'
         UNION ALL
         SELECT u, 'p4-member-' || u || '@rbs.test', 'VE', 'member', 'Miembro P4'
         FROM unnest($2::uuid[]) AS t(u)`,
        [leaderId, memberIds]
      );
      await db.query(
        `INSERT INTO groups (id, country_code, name, name_normalized, logo_phash, principal_leader)
         VALUES ($1, 'VE', 'P4 Club', 'p4club', decode('0000000000000000', 'hex'), $2)`,
        [groupId, leaderId]
      );
      await db.query(
        `INSERT INTO group_leaders (group_id, user_id, is_principal) VALUES ($1, $2, true)`,
        [groupId, leaderId]
      );
      await db.query(
        `INSERT INTO memberships (id, group_id, user_id, invite_state, status_kind, accepted_at)
         SELECT gen_random_uuid(), $1, u, 'accepted', 'full',
                TIMESTAMPTZ '2026-01-01 00:00:00+00' + (n || ' days')::interval
         FROM unnest($2::uuid[]) WITH ORDINALITY AS t(u, n)`,
        [groupId, memberIds]
      );
      app = await buildApp({ db, logger: false });

      // La RLS de club_routes exige crear la ruta como líder, no como superusuario.
      const routeRes = await app.inject({
        method: 'POST',
        url: `/v1/groups/${groupId}/routes`,
        headers: { 'x-user-id': leaderId },
        payload: {
          title: 'Ruta P4',
          startsAt: new Date(Date.now() + 86400000).toISOString()
        }
      });
      expect(routeRes.statusCode).toBe(201);
      routeId = String(routeRes.json().route.id);

      for (const memberId of memberIds) {
        const rsvpRes = await app.inject({
          method: 'POST',
          url: `/v1/routes/${routeId}/rsvp`,
          headers: { 'x-user-id': memberId },
          payload: { status: 'confirmed' }
        });
        expect(rsvpRes.statusCode).toBe(201);
      }
    });

    afterAll(async () => {
      await app?.close();
      await pool?.end();
    });

    it('/v1/groups/:id/members: limit y cursor sin OFFSET', async () => {
      const first = await app.inject({
        method: 'GET',
        url: `/v1/groups/${groupId}/members?limit=2`,
        headers: { 'x-user-id': leaderId }
      });
      expect(first.statusCode).toBe(200);
      const page1 = first.json();
      expect(page1.members).toHaveLength(2);
      expect(page1.nextCursor).toBeTruthy();

      const second = await app.inject({
        method: 'GET',
        url: `/v1/groups/${groupId}/members?limit=2&cursor=${encodeURIComponent(page1.nextCursor)}`,
        headers: { 'x-user-id': leaderId }
      });
      expect(second.statusCode).toBe(200);
      const page2 = second.json();
      expect(page2.members).toHaveLength(2);
      const ids1 = page1.members.map((m: { userId: string }) => m.userId);
      const ids2 = page2.members.map((m: { userId: string }) => m.userId);
      expect(ids2.every((id: string) => !ids1.includes(id))).toBe(true);

      const unbounded = await app.inject({
        method: 'GET',
        url: `/v1/groups/${groupId}/members?limit=9999`,
        headers: { 'x-user-id': leaderId }
      });
      expect(unbounded.json().members.length).toBeLessThanOrEqual(200);
    });

    it('/v1/routes/:id/rsvps: limit y cursor sin OFFSET', async () => {
      const first = await app.inject({
        method: 'GET',
        url: `/v1/routes/${routeId}/rsvps?limit=2`,
        headers: { 'x-user-id': leaderId }
      });
      expect(first.statusCode).toBe(200);
      const page1 = first.json();
      expect(page1.scope).toBe('full');
      expect(page1.rsvps).toHaveLength(2);
      expect(page1.nextCursor).toBeTruthy();

      const second = await app.inject({
        method: 'GET',
        url: `/v1/routes/${routeId}/rsvps?limit=2&cursor=${encodeURIComponent(page1.nextCursor)}`,
        headers: { 'x-user-id': leaderId }
      });
      expect(second.statusCode).toBe(200);
      const page2 = second.json();
      expect(page2.rsvps).toHaveLength(2);
      const ids1 = page1.rsvps.map((r: { user_id: string }) => r.user_id);
      const ids2 = page2.rsvps.map((r: { user_id: string }) => r.user_id);
      expect(ids2.every((id: string) => !ids1.includes(id))).toBe(true);
      expect(page1.summary.total).toBe(5);
    });
  });
});
