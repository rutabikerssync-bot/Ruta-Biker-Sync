import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const backendRoot = fileURLToPath(new URL('..', import.meta.url));

function collectSourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(fullPath));
    } else if (/\.(?:[cm]?ts|[cm]?js)$/.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

describe('Dependencias directas no utilizadas (Ítem 7/7: 6b)', () => {
  it('pino no debe estar declarado como dependencia directa en backend/package.json', () => {
    const pkgPath = path.join(backendRoot, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    expect(pkg.dependencies).toBeDefined();
    expect(Object.prototype.hasOwnProperty.call(pkg.dependencies, 'pino')).toBe(false);
  });

  it('no existen imports directos de pino en backend/src ni en backend/scripts', () => {
    const files = [
      ...collectSourceFiles(path.join(backendRoot, 'src')),
      ...collectSourceFiles(path.join(backendRoot, 'scripts'))
    ];
    expect(files.length).toBeGreaterThan(0);

    const importPattern = /(?:from\s+['"]pino(?:\/[^'"]*)?['"]|require\(\s*['"]pino(?:\/[^'"]*)?['"]\s*\)|import\(\s*['"]pino(?:\/[^'"]*)?['"]\s*\))/;
    const matches: string[] = [];
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      if (importPattern.test(content)) {
        matches.push(path.relative(backendRoot, file));
      }
    }
    expect(matches).toEqual([]);
  });
});
