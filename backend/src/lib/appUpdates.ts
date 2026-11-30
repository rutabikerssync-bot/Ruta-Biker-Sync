/**
 * Configuración remota y metadata de releases para la app Android (sideload).
 *
 * Las fuentes son DOS JSON públicos y un APK opcional en `backend/public`.
 * Nada de esto sustituye al contrato canónico `/v1/app/version`, que se
 * enriquece de forma aditiva para no romper a los clientes ya instalados.
 *
 * Reglas de seguridad:
 * - El nombre del APK se valida contra un patrón estricto: nunca se acepta
 *   una ruta relativa del cliente ni un nombre con `..` o separadores.
 * - El SHA-256 se calcula en el SERVIDOR leyendo el archivo real. El JSON no
 *   contiene hashes escritos a mano que puedan quedar desactualizados.
 * - Si falta el JSON o el APK, se devuelve un valor seguro por defecto:
 *   banner desactivado y `available: false` (sin descarga ni diálogo).
 */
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
  // Un componente único: evita traversal y URLs de APK fuera de /downloads/.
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

async function readValidatedJson<T>(
  filePath: string,
  schema: z.ZodType<T>,
  fallback: T,
  label: string
): Promise<T> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = schema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      console.warn(`⚠️ ${label} inválido; se usa la configuración segura por defecto.`);
      return fallback;
    }
    return parsed.data;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(`⚠️ No se pudo leer ${label}; se usa la configuración segura por defecto.`);
    }
    return fallback;
  }
}

let apkHashCache: { key: string; sha256: string } | null = null;

async function sha256ForApk(apkPath: string): Promise<string> {
  try {
    const stat = await fs.stat(apkPath);
    if (!stat.isFile()) {
      apkHashCache = null;
      return '';
    }
    const key = `${stat.size}:${stat.mtimeMs}`;
    if (apkHashCache?.key === key) return apkHashCache.sha256;

    const bytes = await fs.readFile(apkPath);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    apkHashCache = { key, sha256 };
    return sha256;
  } catch {
    apkHashCache = null;
    return '';
  }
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
    // Sin APK real no hay release instalable: el cliente no muestra diálogo.
    available: sha256.length === 64,
    versionCode: release.versionCode,
    versionName: release.versionName,
    apkUrl: `/downloads/${release.apkFile}`,
    sha256,
    releaseNotes: release.releaseNotes,
    mandatory: release.mandatory
  };
}
