import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * fastifyStatic sirve dist/public cuando el backend arranca desde dist/index.js.
 * tsc no copia recursos estáticos; este script copia los assets livianos y enlaza
 * simbólicamente `videos` y `downloads` (155+ MB) en vez de duplicarlos en disco.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = resolve(root, 'public');
const target = resolve(root, 'dist', 'public');
const SYMLINK_ONLY_DIRS = new Set(['videos', 'downloads']);

if (!existsSync(source)) {
  throw new Error(`No existe el directorio público: ${source}`);
}

mkdirSync(target, { recursive: true });

for (const entry of readdirSync(source)) {
  const srcPath = resolve(source, entry);
  const dstPath = resolve(target, entry);

  if (SYMLINK_ONLY_DIRS.has(entry)) {
    if (existsSync(dstPath)) {
      const stat = lstatSync(dstPath);
      if (stat.isSymbolicLink()) continue;
      rmSync(dstPath, { recursive: true, force: true });
    }
    symlinkSync(srcPath, dstPath, 'dir');
    continue;
  }

  cpSync(srcPath, dstPath, { recursive: true, force: true });
}

console.log(`Recursos públicos sincronizados (sin duplicar videos/downloads): ${source} -> ${target}`);
