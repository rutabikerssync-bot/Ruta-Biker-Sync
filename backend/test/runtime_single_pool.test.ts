import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { pool, runMigrations } from '../src/db/pool.js';
import { withUserDb } from '../src/db/withUserDb.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const srcDir = join(here, '..', 'src');

function listTsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? listTsFiles(full) : entry.name.endsWith('.ts') ? [full] : [];
  });
}

describe('P2 — un único pool en runtime', () => {
  beforeAll(async () => {
    await runMigrations(pool);
    await pool.query(`
      TRUNCATE TABLE
        club_route_rsvps, club_routes,
        refresh_tokens, rate_limit_events, ephemeral_telemetry, imitation_reports,
        play_events, ride_mesh_metrics, leader_vote_ballots, leader_votes,
        moderation_reports, consents, emergency_access_log, badges, rank_progress,
        ride_participants, ride_groups, rides, group_transfers, invitations,
        memberships, group_leaders, groups, subscriptions, users
      RESTART IDENTITY CASCADE
    `);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('index.ts usa el singleton y solo existe una llamada createPgPool() en src', () => {
    const indexSource = readFileSync(join(srcDir, 'index.ts'), 'utf8');
    expect(indexSource).toMatch(/import\s*\{[^}]*\bpool\b[^}]*\}\s*from\s*'\.\/db\/pool\.js'/);
    expect(indexSource).not.toMatch(/\bcreatePgPool\s*\(/);

    const calls = listTsFiles(srcDir).flatMap((file) => {
      const source = readFileSync(file, 'utf8');
      return source.match(/\bcreatePgPool\(\)/g) ?? [];
    });
    expect(calls).toHaveLength(1);

    const tierSource = readFileSync(join(srcDir, 'modules', 'groups', 'tier.ts'), 'utf8');
    expect(tierSource).not.toMatch(/import\s*\{[^}]*\bpool\b[^}]*\}/);
    expect(tierSource).toMatch(/import type \{ DbExecutor \}/);
    expect(tierSource).not.toMatch(/db:\s*DbExecutor\s*=\s*pool/);
  });

  it('el único pool cabe en max_connections del servidor', async () => {
    const res = await pool.query<{ max_connections: string }>('SHOW max_connections');
    const expectedMax = Number(process.env.PG_POOL_MAX ?? 20);

    expect(pool.options.max).toBe(expectedMax);
    expect(Number(res.rows[0].max_connections)).toBeGreaterThanOrEqual(pool.options.max ?? expectedMax);
  }, 15000);

  it('el pool único mantiene RLS por transacción sin fuga de identidad', async () => {
    const leaderA = randomUUID();
    const memberA = randomUUID();
    const leaderB = randomUUID();
    const groupA = randomUUID();
    const groupB = randomUUID();

    await pool.query(
      `INSERT INTO users (id, email, country_code, account_type, display_name)
       VALUES ($1, $2, 'VE', 'leader', 'Pool Leader A'),
              ($3, $4, 'VE', 'member', 'Pool Member A'),
              ($5, $6, 'VE', 'leader', 'Pool Leader B')`,
      [
        leaderA, `pool-leader-a-${leaderA}@rbs.test`,
        memberA, `pool-member-a-${memberA}@rbs.test`,
        leaderB, `pool-leader-b-${leaderB}@rbs.test`
      ]
    );
    await pool.query(
      `INSERT INTO groups (id, country_code, name, name_normalized, logo_phash, principal_leader)
       VALUES ($1, 'VE', 'Pool Club A', 'poolcluba', decode('0000000000000000', 'hex'), $2),
              ($3, 'VE', 'Pool Club B', 'poolclubb', decode('0000000000000000', 'hex'), $4)`,
      [groupA, leaderA, groupB, leaderB]
    );
    await pool.query(
      `INSERT INTO group_leaders (group_id, user_id, is_principal)
       VALUES ($1, $2, true), ($3, $4, true)`,
      [groupA, leaderA, groupB, leaderB]
    );
    await pool.query(
      `INSERT INTO memberships (id, group_id, user_id, status_kind, invite_state, accepted_at)
       VALUES ($1, $2, $3, 'full', 'accepted', now()),
              ($4, $5, $6, 'full', 'accepted', now())`,
      [randomUUID(), groupA, memberA, randomUUID(), groupB, leaderB]
    );

    const created = await withUserDb(pool, leaderA, (client) =>
      client.query<{ id: string }>(
        `INSERT INTO club_routes (group_id, created_by, title, status)
         VALUES ($1, $2, 'Ruta pool único', 'published') RETURNING id`,
        [groupA, leaderA]
      )
    );
    const routeId = created.rows[0].id;

    const asMemberA = await withUserDb(pool, memberA, (client) =>
      client.query<{ id: string }>('SELECT id FROM club_routes')
    );
    expect(asMemberA.rows.map((row) => row.id)).toContain(routeId);

    const asLeaderB = await withUserDb(pool, leaderB, (client) =>
      client.query<{ id: string }>('SELECT id FROM club_routes')
    );
    expect(asLeaderB.rows).toHaveLength(0);

    const withoutIdentity = await pool.query<{ id: string }>('SELECT id FROM club_routes');
    expect(withoutIdentity.rows).toHaveLength(0);
  }, 20000);
});
