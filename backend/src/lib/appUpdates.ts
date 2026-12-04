/**
 * Configuración remota y metadata de releases para la app Android (sideload).
 *
 * Optimizaciones:
 * - Caché por `(size, mtimeMs)` para JSON de configuración/release (evita lectura y parseo en cada petición).
 * - Cálculo de SHA-256 en streaming (`createReadStream`) para evitar cargar APKs grandes en RAM.
 */
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');

export const APP_CONFIG_FILE = path.join(publicDir, 'app-config.json');
export const APP_RELEASE_FILE = path.join(publicDir, 'app-release.json');
export const APK_DOWNLOAD_DIR = path.join(publicDir, 'downloads');

export const MaintenanceBannerSchema = z.object({
  enabled: z.boolean(),
  title: z.string().min(1).max(80),
  message: z.string().max(500)
});

export const AppConfigSchema = z.object({
  configVersion: z.number().int().positive(),
  values: z.object({ maintenanceBanner: MaintenanceBannerSchema })
});

export const AppReleaseSchema = z.object({
  versionCode: z.number().int().positive(),
  versionName: z.string().min(1).max(40),
  apkFile: z.string().min(1).max(120).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*\.apk$/),
  releaseNotes: z.string().max(1000),
  mandatory: z.boolean()
});

export type AppConfig = z.infer<typeof AppConfigSchema>;
export type AppRelease = z.infer<typeof AppReleaseSchema>;

export interface AppUpdateInfo {
  available: boolean;
  versionCode: number;
  versionName: string;
  apkUrl: string;
  sha256: string;
  releaseNotes: string;
  mandatory: boolean;
}

export const DEFAULT_APP_CONFIG: AppConfig = {
  configVersion: 1,
  values: {
    maintenanceBanner: { enabled: false, title: 'Mantenimiento', message: '' }
  }
};

export const DEFAULT_APP_UPDATE: AppUpdateInfo = {
  available: false,
  versionCode: 1,
  versionName: '0.1.0',
  apkUrl: '/downloads/ruta-biker-sync.apk',
  sha256: '',
  releaseNotes: '',
  mandatory: false
};

interface JsonCacheEntry<T> {
  statKey: string;
  value: T;
}

const jsonCache = new Map<string, JsonCacheEntry<unknown>>();

async function readValidatedJson<T>(
  filePath: string,
  schema: z.ZodType<T>,
  fallback: T,
  label: string
): Promise<T> {
  try {
    const stat = await fs.stat(filePath);
    const statKey = `${stat.size}:${stat.mtimeMs}`;
    const cached = jsonCache.get(filePath);
    if (cached && cached.statKey === statKey) {
      return cached.value as T;
    }

    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = schema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      console.warn(`⚠️ ${label} inválido; se usa la configuración segura por defecto.`);
      jsonCache.delete(filePath);
      return fallback;
    }
    jsonCache.set(filePath, { statKey, value: parsed.data });
    return parsed.data;
  } catch (error) {
    jsonCache.delete(filePath);
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(`⚠️ No se pudo leer ${label}; se usa la configuración segura por defecto.`);
    }
    return fallback;
  }
}

let apkHashCache: { key: string; sha256: string } | null = null;

function streamSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath, { highWaterMark: 256 * 1024 });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function sha256ForApk(apkPath: string): Promise<string> {
  try {
    const stat = await fs.stat(apkPath);
    if (!stat.isFile()) {
      apkHashCache = null;
      return '';
    }
    const key = `${apkPath}:${stat.size}:${stat.mtimeMs}`;
    if (apkHashCache?.key === key) return apkHashCache.sha256;

    const sha256 = await streamSha256(apkPath);
    apkHashCache = { key, sha256 };
    return sha256;
  } catch {
    apkHashCache = null;
    return '';
  }
}

export function clearAppUpdateCaches(): void {
  jsonCache.clear();
  apkHashCache = null;
}

export async function readAppConfig(): Promise<AppConfig> {
  return readValidatedJson(APP_CONFIG_FILE, AppConfigSchema, DEFAULT_APP_CONFIG, 'app-config.json');
}

export async function readAppRelease(): Promise<AppRelease> {
  return readValidatedJson(APP_RELEASE_FILE, AppReleaseSchema, {
    versionCode: DEFAULT_APP_UPDATE.versionCode,
    versionName: DEFAULT_APP_UPDATE.versionName,
    apkFile: 'ruta-biker-sync.apk',
    releaseNotes: '',
    mandatory: false
  }, 'app-release.json');
}

export async function readAppUpdate(): Promise<AppUpdateInfo> {
  const release = await readAppRelease();
  const apkPath = path.join(APK_DOWNLOAD_DIR, release.apkFile);
  const sha256 = await sha256ForApk(apkPath);

  return {
    available: sha256.length === 64,
    versionCode: release.versionCode,
    versionName: release.versionName,
    apkUrl: `/downloads/${release.apkFile}`,
    sha256,
    releaseNotes: release.releaseNotes,
    mandatory: release.mandatory
  };
}
