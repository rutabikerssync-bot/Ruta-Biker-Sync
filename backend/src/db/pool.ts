import pg, { type Client, type Pool, type PoolClient, type PoolConfig, type QueryResult, type QueryResultRow } from 'pg';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface DbExecutor {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  query<R extends QueryResultRow = any>(text: string, values?: unknown[]): Promise<QueryResult<R>>;
  end(): Promise<void>;
  /**
   * Presente en pg.Pool; ausente en mocks/degradados. Se tipa como Client
   * porque PoolClient extiende Client y hereda connect(): Promise<Client>.
   */
  connect?: () => Promise<Client>;
}

/** DbExecutor con sesión transaccional real (PoolClient) para RLS. */
export type RlsDbExecutor = Omit<DbExecutor, 'connect'> & {
  connect: () => Promise<PoolClient>;
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const MIGRATION_FILES = [
  '0001_init.sql',
  '0002_phase2_rules.sql',
  '0003_phase3_rides_manifest.sql',
  '0004_phase6_gamification.sql',
  '0005_phase8_admin_support_analytics.sql',
  '0006_invitation_type.sql',
  '0007_vault_e2ee.sql',
  '0008_vault_recovery_rate_limit.sql',
  '0009_vault_attempts_set_null.sql',
  '0010_rate_limiting_auth_invites.sql',
  '0011_fcm_tokens.sql',
  '0012_sos_radar.sql',
  '0013_sos_mesh_bridge.sql',
  '0014_profile_enrichment.sql',
  '0015_add_mf_tier.sql',
  '0016_club_profile.sql',
  '0017_club_routes_and_profile_version.sql',
  '0018_routes_description_and_permissions.sql',
  '0019_open_qr_invitations.sql',
  '0020_ride_lifecycle.sql',
  '0021_ride_manifest_secret.sql',
  '0022_sos_public_keys.sql',
  '0023_notification_send_guard.sql',
  '0024_user_bike_garage.sql',
  '0025_club_custom_roles_and_decisions.sql',
  '0026_promo_banners.sql',
  '0027_club_routes_waypoints.sql',
  '0028_auto_complete_home_routes.sql',
  '0029_club_routes_manifest_secret.sql',
  '0030_public_rides_and_club_socials.sql',
  '0031_public_rides_country.sql',
  '0032_query_indexes.sql',
  '0033_hot_indexes_and_fixes.sql',
  '0034_pilot_telemetry.sql',
  '0035_ride_telemetry_events.sql',
  '0036_support_report_replies.sql'
] as const;

interface LoadedMigration {
  version: string;
  sql: string;
  checksum: string;
}

let cachedMigrations: LoadedMigration[] | null = null;

function resolveMigrationsDir(): string {
  return fs.existsSync(path.join(__dirname, 'migrations'))
    ? path.join(__dirname, 'migrations')
    : path.resolve(__dirname, '..', '..', 'src', 'db', 'migrations');
}

function loadMigrations(): LoadedMigration[] {
  if (cachedMigrations) return cachedMigrations;
  const migrationsDir = resolveMigrationsDir();
  cachedMigrations = MIGRATION_FILES
    .map((version) => ({ version, filePath: path.join(migrationsDir, version) }))
    .filter(({ filePath }) => fs.existsSync(filePath))
    .map(({ version, filePath }) => {
      const sql = fs.readFileSync(filePath, 'utf8');
      const checksum = createHash('sha256').update(sql, 'utf8').digest('hex');
      return { version, sql, checksum };
    });
  return cachedMigrations;
}

function resolveDefaultConnectionString(): string {
  if (process.env.DATABASE_URL || process.env.PG_TEST_URL) {
    return (process.env.DATABASE_URL ?? process.env.PG_TEST_URL)!;
  }
  for (const filename of ['.env', '.env.example']) {
    const filePath = path.join(process.cwd(), filename);
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, 'utf8');
      const dbUrlMatch = content.match(/^DATABASE_URL=(.+)$/m);
      if (dbUrlMatch?.[1]) {
        return dbUrlMatch[1].trim();
      }
      const pgTestMatch = content.match(/^PG_TEST_URL=(.+)$/m);
      if (pgTestMatch?.[1]) {
        return pgTestMatch[1].trim();
      }
    }
  }
  return 'postgres://rbs:rbs_dev_password@localhost:5433/rbs';
}

function resolveTestDefaultConnectionString(): string {
  if (process.env.PG_TEST_URL) return process.env.PG_TEST_URL;
  for (const filename of ['.env', '.env.example']) {
    const filePath = path.join(process.cwd(), filename);
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, 'utf8');
      const pgTestMatch = content.match(/^PG_TEST_URL=(.+)$/m);
      if (pgTestMatch?.[1]) return pgTestMatch[1].trim();
    }
  }
  return 'postgres://rbs:rbs_dev_password@localhost:5433/rbs_test';
}

export function createPgPool(
  connectionString?: string,
  overrides: Partial<PoolConfig> = {}
): Pool {
  const resolvedConnectionString = connectionString
    ?? (process.env.VITEST ? resolveTestDefaultConnectionString() : resolveDefaultConnectionString());

  // Salvaguarda: las suites de tests no deben truncar nunca la BD principal.
  if (process.env.VITEST) {
    let dbName = '';
    try {
      dbName = new URL(resolvedConnectionString).pathname.replace(/^\//, '');
    } catch {
      // URL inválida: pg la validará al conectar
    }
    if (dbName === 'rbs') {
      throw new Error('[db.pool] VITEST no puede usar la BD principal "rbs"; configura PG_TEST_URL=.../rbs_test');
    }
  }

  const envMax = Number(process.env.PG_POOL_MAX);
  const defaultMax = Number.isFinite(envMax) && envMax > 0 ? Math.trunc(envMax) : 20;

  const createdPool = new pg.Pool({
    connectionString: resolvedConnectionString,
    max: defaultMax,
    min: process.env.VITEST ? 0 : 2,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000,
    query_timeout: 20000,
    ...overrides
  });

  createdPool.on('error', (err) => {
    console.error('[db.pool] idle client error (connection dropped)', err);
  });

  return createdPool;
}

export const pool: Pool = createPgPool();

export function readInitMigrationSql(): string {
  return loadMigrations().map((m) => m.sql).join('\n');
}

export async function runMigrations(db: DbExecutor): Promise<void> {
  const migrations = loadMigrations();
  if (migrations.length === 0) return;

  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version    TEXT PRIMARY KEY,
        checksum   TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    const appliedRes = await db.query<{ version: string; checksum: string }>(
      `SELECT version, checksum FROM schema_migrations`
    );
    const applied = new Map<string, string>();
    for (const row of appliedRes.rows) {
      if (row?.version) applied.set(String(row.version), String(row.checksum ?? ''));
    }

    const pending = migrations.filter((m) => applied.get(m.version) !== m.checksum);
    if (pending.length === 0) {
      return;
    }

    for (const migration of pending) {
      await db.query(migration.sql);
      await db.query(
        `INSERT INTO schema_migrations (version, checksum, applied_at)
         VALUES ($1, $2, now())
         ON CONFLICT (version) DO UPDATE SET checksum = EXCLUDED.checksum, applied_at = now()`,
        [migration.version, migration.checksum]
      );
    }
  } catch (err) {
    // Compatibilidad con ejecutores simplificados/mocks que no soportan schema_migrations
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('schema_migrations')) {
      await db.query(readInitMigrationSql());
      return;
    }
    throw err;
  }
}
