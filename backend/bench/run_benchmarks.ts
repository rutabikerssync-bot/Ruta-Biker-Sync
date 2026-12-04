import { performance } from 'node:perf_hooks';
import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPgPool, runMigrations } from '../src/db/pool.js';
import { buildApp } from '../src/app.js';
import { OpsMetricsCollector } from '../src/lib/opsMetrics.js';
import { findActiveClubMembers } from '../src/lib/clubAccessGuards.js';
import { dispatchSosNotificationsInBatches } from '../src/lib/sosRoutes.js';
import { getAdminAnalyticsOverview, invalidateAdminAnalyticsCache } from '../src/lib/admin.js';
import { readRedactedLogTailAsync, redactBackendLogLine, tailLogLines } from '../src/lib/debugLogs.js';
import { issueSessionToken } from '../src/lib/auth.js';
import type { FcmService, SendResult } from '../src/lib/fcm.js';

const TEST_DB_URL =
  process.env.PG_TEST_URL ??
  process.env.DATABASE_URL ??
  'postgres://rbs:rbs_dev_password@127.0.0.1:5433/rbs_test';

const OUTPUT_PATH =
  process.env.BENCH_OUTPUT_PATH ??
  '/home/josemfcheo/.t3/userdata/providers/antigravity/ac0a3dfd6dddb20962cecff6ee5fe65e19d3923be20e52c5ab52ff877f7e4c32/antigravity-acp/brain/0433fcb6-b71f-465b-a864-82f324bd6021/scratch/backend_bench_results.json';

interface BenchMetric {
  name: string;
  beforeMs: number;
  afterMs: number;
  speedup: number;
  details: Record<string, unknown>;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Aproxima la complejidad ciclomática (McCabe) contando ramas de decisión en TypeScript.
 */
function estimateCyclomaticComplexity(source: string): { lines: number; decisionPoints: number; complexity: number } {
  const cleaned = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/(['"`])(?:\\.|(?!\1)[^\\\n])*\1/g, '""');
  const lines = source.split('\n').length;
  const regex = /\b(if|else\s+if|for|while|case|catch)\b|&&|\|\||\?\?|\?(?![.:])/g;
  const matches = cleaned.match(regex);
  const decisionPoints = matches ? matches.length : 0;
  return { lines, decisionPoints, complexity: decisionPoints + 1 };
}

/** Implementación original (ANTES) de OpsMetricsCollector usando Array.shift()/splice() */
class LegacyOpsMetricsCollector {
  private readonly samples: Array<{ at: number; durationMs: number; statusCode: number }> = [];
  private readonly routes = new Map<string, Array<{ at: number; durationMs: number; statusCode: number }>>();

  record(durationMs: number, statusCode: number, route: string, at: number): void {
    this.samples.push({ at, durationMs, statusCode });
    const cutoff = at - 300_000;
    while (this.samples.length > 0 && this.samples[0].at < cutoff) this.samples.shift();
    if (this.samples.length > 20_000) this.samples.splice(0, this.samples.length - 20_000);

    let list = this.routes.get(route);
    if (!list) {
      list = [];
      this.routes.set(route, list);
    }
    list.push({ at, durationMs, statusCode });
    while (list.length > 0 && list[0].at < cutoff) list.shift();
    if (list.length > 2_000) list.splice(0, list.length - 2_000);
  }
}

async function main(): Promise<void> {
  const pool = createPgPool(TEST_DB_URL);
  await pool.query('SELECT 1');
  await runMigrations(pool);

  const results: BenchMetric[] = [];
  const cleanupIds: { users: string[]; groups: string[] } = { users: [], groups: [] };

  try {
    // -------------------------------------------------------------------------
    // 1. OpsMetricsCollector: Legacy Array.shift/splice vs O(1) TypedArray Ring Buffer
    // -------------------------------------------------------------------------
    {
      const now = Date.now();
      const legacy = new LegacyOpsMetricsCollector();
      const optimized = new OpsMetricsCollector();

      for (let i = 0; i < 20_000; i += 1) {
        legacy.record(12.5, 200, '/v1/users/me', now + i);
        optimized.record(12.5, 200, '/v1/users/me', now + i);
      }

      const N = 15_000;
      const t0 = performance.now();
      for (let i = 0; i < N; i += 1) {
        legacy.record(8.4, 200, '/v1/users/me', now + 20_000 + i);
      }
      const beforeMs = performance.now() - t0;

      const t1 = performance.now();
      for (let i = 0; i < N; i += 1) {
        optimized.record(8.4, 200, '/v1/users/me', now + 20_000 + i);
      }
      const afterMs = performance.now() - t1;

      results.push({
        name: 'opsMetrics_ring_buffer',
        beforeMs: round2(beforeMs),
        afterMs: round2(afterMs),
        speedup: round2(beforeMs / Math.max(afterMs, 0.001)),
        details: { prefillSamples: 20_000, recordedSamples: N }
      });
    }

    // -------------------------------------------------------------------------
    // 2. POST /v1/notifications/send Batch ACL Query (1+150 sequential vs 1 batch ANY())
    // -------------------------------------------------------------------------
    {
      const suffix = randomUUID().slice(0, 8);
      const leaderId = randomUUID();
      const groupId = randomUUID();
      const memberIds: string[] = [];
      for (let i = 0; i < 150; i += 1) memberIds.push(randomUUID());
      cleanupIds.users.push(leaderId, ...memberIds);
      cleanupIds.groups.push(groupId);

      await pool.query(
        `INSERT INTO users (id, email, display_name, country_code, account_type, status)
         SELECT uid, 'bench-acl-' || $2 || '-' || ord || '@rbs.test', 'Rider ' || ord, 'MX',
                CASE WHEN ord = 1 THEN 'leader' ELSE 'member' END, 'active'
         FROM unnest($1::uuid[]) WITH ORDINALITY AS t(uid, ord)`,
        [[leaderId, ...memberIds], suffix]
      );
      await pool.query(
        `INSERT INTO groups (id, country_code, name, name_normalized, logo_phash, principal_leader, status)
         VALUES ($1, 'MX', $2, $3, $4, $5, 'active')`,
        [groupId, `Bench ACL ${suffix}`, `benchacl${suffix}`, Buffer.alloc(8, 1), leaderId]
      );
      await pool.query(
        `INSERT INTO group_leaders (group_id, user_id, is_principal) VALUES ($1, $2, true)`,
        [groupId, leaderId]
      );
      await pool.query(
        `INSERT INTO memberships (id, group_id, user_id, status_kind, invite_state, accepted_at)
         SELECT gen_random_uuid(), $1, uid, 'full', 'accepted', now()
         FROM unnest($2::uuid[]) AS t(uid)`,
        [groupId, memberIds]
      );

      const allUsers = [leaderId, ...memberIds];

      // BEFORE: 1 + 150 sequential SQL queries
      const t0 = performance.now();
      for (const uid of allUsers) {
        await pool.query(
          `SELECT 1 FROM memberships
            WHERE group_id = $1 AND user_id = $2
              AND status_kind IN ('full', 'prospect') AND invite_state = 'accepted'
           UNION
           SELECT 1 FROM group_leaders WHERE group_id = $1 AND user_id = $2
           LIMIT 1`,
          [groupId, uid]
        );
      }
      const beforeMs = performance.now() - t0;

      // AFTER: 1 single batch query
      const t1 = performance.now();
      const found = await findActiveClubMembers(pool, groupId, allUsers);
      const afterMs = performance.now() - t1;

      if (found.size !== allUsers.length) {
        throw new Error(`Expected ${allUsers.length} members, got ${found.size}`);
      }

      results.push({
        name: 'notifications_send_batch_acl',
        beforeMs: round2(beforeMs),
        afterMs: round2(afterMs),
        speedup: round2(beforeMs / Math.max(afterMs, 0.001)),
        details: { recipients: memberIds.length, beforeSqlQueries: allUsers.length, afterSqlQueries: 1 }
      });

      // -----------------------------------------------------------------------
      // 3. GET /v1/groups/:id/votes: N+1 Ballots Query vs 1 Batch ANY() Query
      // -----------------------------------------------------------------------
      const voteIds: string[] = [];
      for (let i = 0; i < 60; i += 1) voteIds.push(randomUUID());
      await pool.query(
        `INSERT INTO leader_votes (id, group_id, proposal, target_id, proposed_by, state, expires_at)
         SELECT vid, $1, 'remove_member', $2, $3, 'open', now() + interval '48 hours'
         FROM unnest($4::uuid[]) AS t(vid)`,
        [groupId, memberIds[0], leaderId, voteIds]
      );
      await pool.query(
        `INSERT INTO leader_vote_ballots (vote_id, leader, approve)
         SELECT vid, $1, true FROM unnest($2::uuid[]) AS t(vid)`,
        [leaderId, voteIds]
      );

      // BEFORE: 1 + 60 per-vote sequential queries
      const tv0 = performance.now();
      for (const vid of voteIds) {
        await pool.query(
          `SELECT b.leader, b.approve, u.display_name AS leader_name
           FROM leader_vote_ballots b
           JOIN users u ON u.id = b.leader
           WHERE b.vote_id = $1 ORDER BY b.leader LIMIT 50`,
          [vid]
        );
      }
      const votesBeforeMs = performance.now() - tv0;

      // AFTER: 1 batch query
      const tv1 = performance.now();
      const batchBallots = await pool.query(
        `SELECT b.vote_id, b.leader, b.approve, u.display_name AS leader_name
         FROM leader_vote_ballots b
         JOIN users u ON u.id = b.leader
         WHERE b.vote_id = ANY($1::uuid[])
         ORDER BY b.vote_id, b.leader`,
        [voteIds]
      );
      const votesAfterMs = performance.now() - tv1;

      results.push({
        name: 'group_votes_batch_ballots',
        beforeMs: round2(votesBeforeMs),
        afterMs: round2(votesAfterMs),
        speedup: round2(votesBeforeMs / Math.max(votesAfterMs, 0.001)),
        details: { votes: voteIds.length, ballotsFetched: batchBallots.rows.length, beforeSqlQueries: voteIds.length, afterSqlQueries: 1 }
      });

      await pool.query(`DELETE FROM leader_vote_ballots WHERE vote_id = ANY($1::uuid[])`, [voteIds]);
      await pool.query(`DELETE FROM leader_votes WHERE id = ANY($1::uuid[])`, [voteIds]);
    }

    // -------------------------------------------------------------------------
    // 4. Migration 0033 Hot Composite Indexes (EXPLAIN ANALYZE: Seq Scan vs Index Scan)
    // -------------------------------------------------------------------------
    {
      const suffix = randomUUID().slice(0, 8);
      const targetUid = randomUUID();
      cleanupIds.users.push(targetUid);
      await pool.query(
        `INSERT INTO users (id, email, display_name, country_code, account_type, status)
         VALUES ($1, $2, 'Index Bench', 'MX', 'member', 'active')`,
        [targetUid, `idx-bench-${suffix}@rbs.test`]
      );
      // Seed 15,000 rows in ephemeral_telemetry + 10,000 in consents to test index selectivity
      await pool.query(
        `INSERT INTO ephemeral_telemetry (user_id, lat, lng, heading, speed, recorded_at, created_at)
         SELECT $1,
                10.0 + (g % 1000) * 0.001,
                -67.0 + (g % 1000) * 0.001,
                0, 0,
                now() - ((g || ' minutes')::interval),
                now() - ((g || ' minutes')::interval)
         FROM generate_series(1, 15000) AS g`,
        [targetUid]
      );
      await pool.query(
        `INSERT INTO consents (id, user_id, group_id, kind, granted, policy_version, created_at)
         SELECT gen_random_uuid(), $1, NULL,
                CASE WHEN g % 3 = 0 THEN 'notifications' ELSE 'location' END,
                true, 'v1', now() - ((g || ' seconds')::interval)
         FROM generate_series(1, 10000) AS g`,
        [targetUid]
      );
      await pool.query('ANALYZE ephemeral_telemetry; ANALYZE consents;');

      const client = await pool.connect();
      try {
        const sql = `SELECT lat, lng, recorded_at FROM ephemeral_telemetry
                     WHERE recorded_at >= now() - interval '30 minutes'
                       AND lat BETWEEN 10.0 AND 10.05
                       AND lng BETWEEN -67.0 AND -66.95
                     ORDER BY recorded_at DESC LIMIT 20`;

        // BEFORE: force Seq Scan (simulating absence of 0033 composite index)
        await client.query('SET enable_indexscan = off; SET enable_bitmapscan = off; SET enable_indexonlyscan = off;');
        const seqExplain = await client.query<{ 'QUERY PLAN': Array<{ 'Execution Time': number }> }>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`
        );
        const seqTimeMs = seqExplain.rows[0]['QUERY PLAN'][0]['Execution Time'];

        // AFTER: default planner with 0033 composite index idx_ephemeral_telemetry_recorded_coords
        await client.query('RESET enable_indexscan; RESET enable_bitmapscan; RESET enable_indexonlyscan;');
        const idxExplain = await client.query<{ 'QUERY PLAN': Array<{ 'Execution Time': number; Plan: { 'Node Type': string } }> }>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`
        );
        const idxPlan = idxExplain.rows[0]['QUERY PLAN'][0];
        const idxTimeMs = idxPlan['Execution Time'];

        results.push({
          name: 'migration_0033_composite_indexes_explain',
          beforeMs: round2(seqTimeMs),
          afterMs: round2(idxTimeMs),
          speedup: round2(seqTimeMs / Math.max(idxTimeMs, 0.001)),
          details: {
            tableRows: 15_000,
            indexUsed: JSON.stringify(idxPlan.Plan).includes('idx_ephemeral_telemetry_recorded_coords'),
            topNodeType: idxPlan.Plan['Node Type']
          }
        });
      } finally {
        client.release();
      }

      await pool.query(`DELETE FROM ephemeral_telemetry WHERE user_id = $1`, [targetUid]);
      await pool.query(`DELETE FROM consents WHERE user_id = $1`, [targetUid]);
    }

    // -------------------------------------------------------------------------
    // 5. POST /v1/sos Batched Parallel FCM Dispatch (60 rescuers @ 10ms RTT)
    // -------------------------------------------------------------------------
    {
      const RTT_MS = 10;
      const RESCUER_COUNT = 60;
      const simulatedFcm = {
        async sendSosProximity(): Promise<SendResult> {
          await new Promise((r) => setTimeout(r, RTT_MS));
          return { successCount: 1, failureCount: 0, messageIds: ['mock'] };
        }
      } as unknown as FcmService;

      const rescuers = Array.from({ length: RESCUER_COUNT }, (_, i) => ({
        user_id: `rescuer-${i}`,
        lat: 10.5 + i * 0.0001,
        lng: -66.9,
        distance_km: 0.5
      }));
      const tokenMap = new Map(rescuers.map((r) => [r.user_id, [`tok-${r.user_id}`]]));

      // BEFORE: sequential loop
      const t0 = performance.now();
      for (const r of rescuers) {
        await simulatedFcm.sendSosProximity(tokenMap.get(r.user_id)!, { sosId: 'sos-1' });
      }
      const beforeMs = performance.now() - t0;

      // AFTER: bounded parallel batching (concurrency 30)
      const t1 = performance.now();
      const notified = await dispatchSosNotificationsInBatches(
        simulatedFcm,
        rescuers,
        tokenMap,
        { sosId: 'sos-1', latitude: 10.5, longitude: -66.9, hasMedicalSheet: true },
        30
      );
      const afterMs = performance.now() - t1;

      results.push({
        name: 'sos_parallel_fcm_dispatch',
        beforeMs: round2(beforeMs),
        afterMs: round2(afterMs),
        speedup: round2(beforeMs / Math.max(afterMs, 0.001)),
        details: { rescuers: RESCUER_COUNT, notified: notified.length, simulatedFcmRttMs: RTT_MS, concurrency: 30 }
      });
    }

    // -------------------------------------------------------------------------
    // 6. GET /v1/users/me Payload & Latency (5.3 MB inline Base64 vs URL-only default)
    // -------------------------------------------------------------------------
    {
      const suffix = randomUUID().slice(0, 8);
      const uid = randomUUID();
      cleanupIds.users.push(uid);
      const bigBlob = Buffer.alloc(1.9 * 1024 * 1024, 0xab); // 1.9 MB x 2 = 3.8 MB raw -> ~5.1 MB Base64
      await pool.query(
        `INSERT INTO users (id, email, display_name, country_code, account_type, status, photo_blob, motorcycle_photo_blob)
         VALUES ($1, $2, 'Payload Bench', 'MX', 'member', 'active', $3, $3)`,
        [uid, `me-bench-${suffix}@rbs.test`, bigBlob]
      );
      await pool.query(`INSERT INTO rank_progress (user_id, valid_rides) VALUES ($1, 12)`, [uid]);

      const app = await buildApp({ db: pool, env: { ...process.env, NODE_ENV: 'test' } });
      await app.ready();
      const token = issueSessionToken(uid, 'access').token;

      try {
        const ITER = 5;
        let beforeBytes = 0;
        const t0 = performance.now();
        for (let i = 0; i < ITER; i += 1) {
          const r = await app.inject({
            method: 'GET',
            url: '/v1/users/me?includePhotoBase64=true',
            headers: { authorization: `Bearer ${token}` }
          });
          beforeBytes = r.rawPayload.length;
        }
        const beforeMs = (performance.now() - t0) / ITER;

        let afterBytes = 0;
        const t1 = performance.now();
        for (let i = 0; i < ITER; i += 1) {
          const r = await app.inject({
            method: 'GET',
            url: '/v1/users/me',
            headers: { authorization: `Bearer ${token}` }
          });
          afterBytes = r.rawPayload.length;
        }
        const afterMs = (performance.now() - t1) / ITER;

        results.push({
          name: 'users_me_omit_inline_photo_base64',
          beforeMs: round2(beforeMs),
          afterMs: round2(afterMs),
          speedup: round2(beforeMs / Math.max(afterMs, 0.001)),
          details: {
            beforePayloadBytes: beforeBytes,
            afterPayloadBytes: afterBytes,
            payloadReductionRatio: round2(beforeBytes / Math.max(afterBytes, 1))
          }
        });
      } finally {
        await app.close();
      }
      await pool.query(`DELETE FROM rank_progress WHERE user_id = $1`, [uid]);
    }

    // -------------------------------------------------------------------------
    // 7. Admin Analytics Overview (9 Sequential Queries x 50 requests vs Parallel + 15s Single-Flight Cache)
    // -------------------------------------------------------------------------
    {
      const CALLS = 50;
      const runLegacySequential = async () => {
        await pool.query(`SELECT COUNT(*) AS total FROM users`);
        await pool.query(`SELECT COUNT(*) AS novato FROM rank_progress`);
        await pool.query(`SELECT COUNT(*) AS total FROM groups`);
        await pool.query(`SELECT country_code, COUNT(*) AS count FROM groups GROUP BY country_code`);
        await pool.query(`SELECT COUNT(*) AS total FROM rides`);
        await pool.query(`SELECT COALESCE(SUM(total_km), 0) AS total_km FROM rank_progress`);
        await pool.query(`SELECT COUNT(*) AS total FROM emergency_access_log`);
        await pool.query(`SELECT COUNT(*) AS total FROM ride_mesh_metrics`);
        await pool.query(`SELECT COUNT(*) AS total FROM subscriptions`);
      };

      const t0 = performance.now();
      for (let i = 0; i < CALLS; i += 1) {
        await runLegacySequential();
      }
      const beforeMs = performance.now() - t0;

      invalidateAdminAnalyticsCache(pool);
      const t1 = performance.now();
      // 50 concurrent/burst dashboard reads inside the 15s single-flight cache window
      await Promise.all(Array.from({ length: CALLS }, () => getAdminAnalyticsOverview(pool)));
      const afterMs = performance.now() - t1;

      results.push({
        name: 'admin_analytics_parallel_cached',
        beforeMs: round2(beforeMs),
        afterMs: round2(afterMs),
        speedup: round2(beforeMs / Math.max(afterMs, 0.001)),
        details: { requests: CALLS, singleFlightWindowSec: 15 }
      });
    }

    // -------------------------------------------------------------------------
    // 8. Debug Logs Tail-Seek (Full 80 MB readFileSync vs Async EOF Tail Seek)
    // -------------------------------------------------------------------------
    {
      const tmpLog = path.join(os.tmpdir(), `rbs-bench-${Date.now()}.log`);
      const line = '2026-12-04T00:00:00Z INFO request user=rider@example.com lat=10.501234 lng=-66.912345\n';
      const chunk = line.repeat(4000); // ~350 KB
      const fd = fs.openSync(tmpLog, 'w');
      for (let i = 0; i < 230; i += 1) fs.writeSync(fd, chunk); // ~80 MB
      fs.closeSync(fd);

      try {
        const t0 = performance.now();
        const rawFull = fs.readFileSync(tmpLog, 'utf8').slice(-2_000_000);
        const legacyOut = tailLogLines(rawFull, 200).map(redactBackendLogLine).join('\n');
        const beforeMs = performance.now() - t0;

        const t1 = performance.now();
        const asyncOut = await readRedactedLogTailAsync(tmpLog, 200);
        const afterMs = performance.now() - t1;

        results.push({
          name: 'debug_logs_async_tail_seek',
          beforeMs: round2(beforeMs),
          afterMs: round2(afterMs),
          speedup: round2(beforeMs / Math.max(afterMs, 0.001)),
          details: { fileSizeMb: round2(fs.statSync(tmpLog).size / (1024 * 1024)), linesMatch: legacyOut.length === asyncOut.length }
        });
      } finally {
        fs.rmSync(tmpLog, { force: true });
      }
    }

    // -------------------------------------------------------------------------
    // 9. Cyclomatic Complexity Reduction on app.ts & Extracted Modules
    // -------------------------------------------------------------------------
    let complexityReport: Record<string, unknown> = {};
    try {
      const beforeAppSrc = execSync('git show origin/main:backend/src/app.ts', {
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024
      });
      const afterAppSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/app.ts'), 'utf8');
      const extractedFiles = [
        'src/lib/adminAuth.ts',
        'src/lib/adminSessionRoutes.ts',
        'src/lib/clubAccessGuards.ts',
        'src/lib/offlineMapRoutes.ts',
        'src/lib/pilotAccess.ts',
        'src/lib/pilotTelemetryRoutes.ts',
        'src/lib/sosRoutes.ts',
        'src/db/bytea.ts'
      ];
      const extractedStats = extractedFiles.map((file) => {
        const src = fs.readFileSync(path.resolve(process.cwd(), file), 'utf8');
        return { file, ...estimateCyclomaticComplexity(src) };
      });
      const beforeApp = estimateCyclomaticComplexity(beforeAppSrc);
      const afterApp = estimateCyclomaticComplexity(afterAppSrc);
      complexityReport = {
        appTsBefore: beforeApp,
        appTsAfter: afterApp,
        appTsLineDelta: afterApp.lines - beforeApp.lines,
        appTsComplexityDelta: afterApp.complexity - beforeApp.complexity,
        extractedModules: extractedStats,
        maxExtractedModuleComplexity: Math.max(...extractedStats.map((s) => s.complexity))
      };
    } catch (err) {
      complexityReport = { error: String(err) };
    }

    const report = {
      generatedAt: new Date().toISOString(),
      nodeVersion: process.version,
      benchmarks: results,
      cyclomaticComplexity: complexityReport
    };

    fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
    fs.writeFileSync(OUTPUT_PATH, JSON.stringify(report, null, 2), 'utf8');

    console.log('\n=== PR B BACKEND BENCHMARKS (BEFORE vs AFTER) ===');
    for (const r of results) {
      console.log(
        `${r.name.padEnd(42)} | BEFORE: ${String(r.beforeMs).padStart(8)} ms | AFTER: ${String(r.afterMs).padStart(7)} ms | SPEEDUP: ${String(r.speedup).padStart(7)}x`
      );
    }
    console.log(`\nSaved JSON report to: ${OUTPUT_PATH}`);
  } finally {
    if (cleanupIds.groups.length > 0) {
      await pool.query(`DELETE FROM memberships WHERE group_id = ANY($1::uuid[])`, [cleanupIds.groups]);
      await pool.query(`DELETE FROM group_leaders WHERE group_id = ANY($1::uuid[])`, [cleanupIds.groups]);
      await pool.query(`DELETE FROM groups WHERE id = ANY($1::uuid[])`, [cleanupIds.groups]);
    }
    if (cleanupIds.users.length > 0) {
      await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [cleanupIds.users]);
    }
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
