import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIGRATION_FILES } from '../src/db/pool.js';

const MIGRATIONS_DIR = join(process.cwd(), 'src', 'db', 'migrations');

describe('MIGRATION_FILES manifest integrity', () => {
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
});
