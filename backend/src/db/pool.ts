import pg, { type Client, type Pool, type PoolClient, type PoolConfig, type QueryResult, type QueryResultRow } from 'pg';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface DbExecutor {
  query<R extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]): Promise<QueryResult<R>>;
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
const MIGRATION_FILENAME_REGEX = /^(\d{4})_[A-Za-z0-9][A-Za-z0-9_.-]*\.sql$/;

export interface LoadedMigration {
  version: string;
  sql: string;
  checksum: string;
}

let cachedMigrations: LoadedMigration[] | null = null;

export function resolveMigrationsDir(): string {
  return fs.existsSync(path.join(__dirname, 'migrations'))
    ? path.join(__dirname, 'migrations')
    : path.resolve(__dirname, '..', '..', 'src', 'db', 'migrations');
}

/**
 * Descubre de forma determinista todos los archivos `.sql` de un directorio de
 * migraciones, validando formato `NNNN_nombre.sql`, orden numérico estricto sin
 * huecos ni duplicados. Elimina el mantenimiento manual de una lista estática.
 */
export function discoverMigrationFiles(migrationsDir: string = resolveMigrationsDir()): string[] {
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`[db.migrations] Directorio de migraciones no encontrado: ${migrationsDir}`);
  }
  const files = fs
    .readdirSync(migrationsDir)
    .filter((entry) => entry.endsWith('.sql'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const seenNumbers = new Set<number>();
  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    const match = MIGRATION_FILENAME_REGEX.exec(file);
    if (!match) {
      throw new Error(`[db.migrations] Nombre de migración inválido: ${file}`);
    }
    const seq = Number(match[1]);
    if (seenNumbers.has(seq)) {
      throw new Error(`[db.migrations] Número de migración duplicado (${match[1]}): ${file}`);
    }
    const expectedSeq = i + 1;
    if (seq !== expectedSeq) {
      throw new Error(
        `[db.migrations] Secuencia discontinua: se esperaba ${String(expectedSeq).padStart(4, '0')}_*.sql y se encontró ${file}`
      );
    }
    seenNumbers.add(seq);
  }
  return files;
}

export const MIGRATION_FILES: readonly string[] = Object.freeze(discoverMigrationFiles());

export function loadMigrationsFromDir(migrationsDir: string): LoadedMigration[] {
  const files = discoverMigrationFiles(migrationsDir);
  return files.map((version) => {
    const filePath = path.join(migrationsDir, version);
    const sql = fs.readFileSync(filePath, 'utf8');
    const checksum = createHash('sha256').update(sql, 'utf8').digest('hex');
    return { version, sql, checksum };
  });
}

function loadMigrations(): LoadedMigration[] {
  if (cachedMigrations) return cachedMigrations;
  cachedMigrations = loadMigrationsFromDir(resolveMigrationsDir());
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

export interface MigrationRunSummary {
  applied: string[];
  skipped: string[];
}

export async function runMigrationsFromList(
  db: DbExecutor,
  migrations: readonly LoadedMigration[]
): Promise<MigrationRunSummary> {
  if (migrations.length === 0) return { applied: [], skipped: [] };

  let appliedMap: Map<string, string>;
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
    appliedMap = new Map<string, string>();
    for (const row of appliedRes.rows) {
      if (row?.version) appliedMap.set(String(row.version), String(row.checksum ?? ''));
    }
  } catch (err) {
    // Compatibilidad con ejecutores simplificados/mocks que no soportan schema_migrations
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('schema_migrations')) {
      await db.query(migrations.map((m) => m.sql).join('\n'));
      return { applied: migrations.map((m) => m.version), skipped: [] };
    }
    throw err;
  }

  const skipped: string[] = [];
  const pending: LoadedMigration[] = [];
  for (const migration of migrations) {
    if (appliedMap.get(migration.version) === migration.checksum) {
      skipped.push(migration.version);
    } else {
      pending.push(migration);
    }
  }

  if (pending.length === 0) {
    return { applied: [], skipped };
  }

  const applied: string[] = [];
  for (const migration of pending) {
    await db.query(migration.sql);
    await db.query(
      `INSERT INTO schema_migrations (version, checksum, applied_at)
       VALUES ($1, $2, now())
       ON CONFLICT (version) DO UPDATE SET checksum = EXCLUDED.checksum, applied_at = now()`,
      [migration.version, migration.checksum]
    );
    applied.push(migration.version);
  }
  return { applied, skipped };
}

export async function runMigrationsFromDir(
  db: DbExecutor,
  migrationsDir: string
): Promise<MigrationRunSummary> {
  return runMigrationsFromList(db, loadMigrationsFromDir(migrationsDir));
}

export async function runMigrations(db: DbExecutor): Promise<void> {
  await runMigrationsFromList(db, loadMigrations());
}
