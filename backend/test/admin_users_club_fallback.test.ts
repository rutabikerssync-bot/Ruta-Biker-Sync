import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createPgPool, runMigrations, type DbExecutor } from '../src/db/pool.js';
import { loginAdminAsCookie } from './helpers/adminSession.js';

const TEST_ADMIN_KEY = 'test-admin-key-users-club-fallback';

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

describe('Directorio admin: club y cargo del fundador sin memberships', () => {
  let db: DbExecutor;
  let app: FastifyInstance;
  let isDbOnline = false;

  const founderId = randomUUID();
  const memberId = randomUUID();
  const soloId = randomUUID();
  const groupId = randomUUID();

  const founderEmail = `founder-${founderId}@test.rbs`;
  const memberEmail = `member-${memberId}@test.rbs`;
  const soloEmail = `solo-${soloId}@test.rbs`;

  beforeAll(async () => {
    try {
      const pool = createPgPool(resolveTestDatabaseUrl());
      await pool.query('SELECT 1');
      await runMigrations(pool);
      db = pool;
      isDbOnline = true;

      for (const [id, email, name] of [
        [founderId, founderEmail, 'Rutero Bikers'],
        [memberId, memberEmail, 'Miembro Ejemplo'],
        [soloId, soloEmail, 'Sin Club Ejemplo']
      ] as const) {
        await db.query(
          `INSERT INTO users (id, email, display_name, country_code, account_type)
           VALUES ($1, $2, $3, 'VE', 'leader') ON CONFLICT (id) DO NOTHING`,
          [id, email, name]
        );
      }

      await db.query(
        `INSERT INTO groups (id, country_code, name, name_normalized, logo_phash, principal_leader)
         VALUES ($1, 'VE', 'Rutero Bikers', 'rutero bikers', $2, $3)
         ON CONFLICT (id) DO NOTHING`,
        [groupId, Buffer.alloc(8, 3), founderId]
      );
      await db.query(
        `INSERT INTO group_leaders (group_id, user_id, is_principal, club_role)
         VALUES ($1, $2, true, 'Presidente')`,
        [groupId, founderId]
      );
      await db.query(
        `INSERT INTO memberships (id, group_id, user_id, status_kind, club_role, invite_state)
         VALUES ($1, $2, $3, 'full', 'tesorero', 'accepted')`,
        [randomUUID(), groupId, memberId]
      );

      app = await buildApp({ db, env: { ...process.env, ADMIN_API_KEY: TEST_ADMIN_KEY } });
      await app.ready();
    } catch (err) {
      console.warn('[admin_users_club_fallback] PostgreSQL offline, skipping integration:', err);
    }
  });

  afterAll(async () => {
    if (app) await app.close();
    if (db && isDbOnline) {
      await db.query('DELETE FROM group_leaders WHERE group_id = $1', [groupId]);
      await db.query('DELETE FROM memberships WHERE group_id = $1', [groupId]);
      await db.query('DELETE FROM groups WHERE id = $1', [groupId]);
      await db.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[founderId, memberId, soloId]]);
      await db.end();
    }
  });

  async function findUser(email: string) {
    const admin = await loginAdminAsCookie(app, TEST_ADMIN_KEY);
    const res = await app.inject({
      method: 'GET',
      url: `/v1/admin/users?search=${encodeURIComponent(email)}`,
      headers: admin.headers()
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      users: Array<{
        email: string;
        currentClubName: string | null;
        currentClubRole: string | null;
      }>;
    };
    return body.users.find((u) => u.email === email);
  }

  it('muestra el club y el cargo del presidente que solo existe en group_leaders', async () => {
    if (!isDbOnline) return;
    const user = await findUser(founderEmail);
    expect(user).toBeDefined();
    expect(user?.currentClubName).toBe('Rutero Bikers');
    expect(user?.currentClubRole).toBe('presidente');
  });

  it('mantiene la memberships aceptada como fuente prioritaria', async () => {
    if (!isDbOnline) return;
    const user = await findUser(memberEmail);
    expect(user?.currentClubName).toBe('Rutero Bikers');
    expect(user?.currentClubRole).toBe('tesorero');
  });

  it('no inventa club para un usuario sin membresía ni liderazgo', async () => {
    if (!isDbOnline) return;
    const user = await findUser(soloEmail);
    expect(user?.currentClubName).toBeNull();
    expect(user?.currentClubRole).toBeNull();
  });
});
