import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MIGRATION_FILES,
  discoverMigrationFiles,
  runMigrationsFromDir,
  type DbExecutor
} from '../src/db/pool.js';

const MIGRATIONS_DIR = join(process.cwd(), 'src', 'db', 'migrations');

describe('MIGRATION_FILES auto-discovery and runner integrity', () => {
  const filesOnDisk = readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith('.sql'))
    .sort();
  const manifest = [...MIGRATION_FILES];

  it('registers every .sql migration file on disk in MIGRATION_FILES', () => {
    const manifestSet = new Set<string>(manifest);
    const missingFromManifest = filesOnDisk.filter((file) => !manifestSet.has(file));
    expect(missingFromManifest).toEqual([]);
  });

  it('references only .sql files that actually exist on disk (no phantom entries)', () => {
    const diskSet = new Set<string>(filesOnDisk);
    const missingOnDisk = manifest.filter((file) => !diskSet.has(file));
    expect(missingOnDisk).toEqual([]);
  });

  it('is strictly ordered numerically without duplicates or gaps', () => {
    expect(new Set(manifest).size).toBe(manifest.length);

    const numbers = manifest.map((file) => {
      const match = /^(\d{4})_/.exec(file);
      expect(match, `Invalid migration filename format: ${file}`).not.toBeNull();
      return Number(match![1]);
    });

    const expectedSequence = Array.from({ length: numbers.length }, (_, i) => i + 1);
    expect(numbers).toEqual(expectedSequence);
  });

  it('auto-discovers newly added .sql files and rejects malformed, duplicate, or gapped sequences', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'rbs-mig-discover-'));
    try {
      writeFileSync(join(tempDir, '0001_init.sql'), 'SELECT 1;');
      writeFileSync(join(tempDir, '0002_second.sql'), 'SELECT 2;');
      writeFileSync(join(tempDir, '.gitkeep'), '');
      expect(discoverMigrationFiles(tempDir)).toEqual(['0001_init.sql', '0002_second.sql']);

      // Adding 0003 is automatically discovered without editing any static list
      writeFileSync(join(tempDir, '0003_third.sql'), 'SELECT 3;');
      expect(discoverMigrationFiles(tempDir)).toEqual([
        '0001_init.sql',
        '0002_second.sql',
        '0003_third.sql'
      ]);

      // Gap (0005 without 0004) fails fast
      writeFileSync(join(tempDir, '0005_gap.sql'), 'SELECT 5;');
      expect(() => discoverMigrationFiles(tempDir)).toThrow(/discontinua/i);
      rmSync(join(tempDir, '0005_gap.sql'));

      // Duplicate numeric prefix fails fast
      writeFileSync(join(tempDir, '0002_dup.sql'), 'SELECT 22;');
      expect(() => discoverMigrationFiles(tempDir)).toThrow(/duplicado/i);
      rmSync(join(tempDir, '0002_dup.sql'));

      // Malformed filename fails fast
      writeFileSync(join(tempDir, 'bad_name.sql'), 'SELECT 0;');
      expect(() => discoverMigrationFiles(tempDir)).toThrow(/inválido/i);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('schema_migrations fast-path skips applied migrations and applies only new or changed ones', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'rbs-mig-run-'));
    try {
      writeFileSync(join(tempDir, '0001_first.sql'), 'CREATE TABLE t1 (id INT);');
      writeFileSync(join(tempDir, '0002_second.sql'), 'CREATE TABLE t2 (id INT);');

      const appliedStore = new Map<string, string>();
      const executedSql: string[] = [];

      const db: DbExecutor = {
        async query(sql: string, params?: unknown[]) {
          if (sql.includes('CREATE TABLE IF NOT EXISTS schema_migrations')) {
            return { rows: [], command: 'CREATE', rowCount: 0, oid: 0, fields: [] };
          }
          if (sql.includes('SELECT version, checksum FROM schema_migrations')) {
            const rows = Array.from(appliedStore.entries()).map(([version, checksum]) => ({
              version,
              checksum
            }));
            return { rows, command: 'SELECT', rowCount: rows.length, oid: 0, fields: [] };
          }
          if (sql.includes('INSERT INTO schema_migrations')) {
            appliedStore.set(String(params?.[0]), String(params?.[1]));
            return { rows: [], command: 'INSERT', rowCount: 1, oid: 0, fields: [] };
          }
          executedSql.push(sql);
          return { rows: [], command: 'OK', rowCount: 0, oid: 0, fields: [] };
        },
        async end() {}
      };

      // Run 1: applies 0001 and 0002
      const firstRun = await runMigrationsFromDir(db, tempDir);
      expect(firstRun).toEqual({
        applied: ['0001_first.sql', '0002_second.sql'],
        skipped: []
      });
      expect(executedSql).toEqual(['CREATE TABLE t1 (id INT);', 'CREATE TABLE t2 (id INT);']);

      // Run 2: fast-path skips both without executing migration SQL
      executedSql.length = 0;
      const secondRun = await runMigrationsFromDir(db, tempDir);
      expect(secondRun).toEqual({
        applied: [],
        skipped: ['0001_first.sql', '0002_second.sql']
      });
      expect(executedSql).toEqual([]);

      // Run 3: adding 0003 applies ONLY 0003
      writeFileSync(join(tempDir, '0003_third.sql'), 'CREATE TABLE t3 (id INT);');
      const thirdRun = await runMigrationsFromDir(db, tempDir);
      expect(thirdRun).toEqual({
        applied: ['0003_third.sql'],
        skipped: ['0001_first.sql', '0002_second.sql']
      });
      expect(executedSql).toEqual(['CREATE TABLE t3 (id INT);']);

      // Run 4: modifying checksum of 0002 re-applies only 0002
      executedSql.length = 0;
      writeFileSync(join(tempDir, '0002_second.sql'), 'CREATE TABLE IF NOT EXISTS t2 (id INT);');
      const fourthRun = await runMigrationsFromDir(db, tempDir);
      expect(fourthRun).toEqual({
        applied: ['0002_second.sql'],
        skipped: ['0001_first.sql', '0003_third.sql']
      });
      expect(executedSql).toEqual(['CREATE TABLE IF NOT EXISTS t2 (id INT);']);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
