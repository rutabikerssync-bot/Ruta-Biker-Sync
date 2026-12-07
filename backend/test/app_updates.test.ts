import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { DbExecutor } from '../src/db/pool.js';
import type { FcmService } from '../src/lib/fcm.js';
import { loginAdminAsCookie } from './helpers/adminSession.js';
import {
  AppConfigSchema,
  AppReleaseSchema,
  readAppConfig,
  readAppRelease,
  readAppUpdate
} from '../src/lib/appUpdates.js';
import { NOTIFICATION_FCM_TYPE, NOTIFICATION_TYPES } from '../src/lib/notificationTypes.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const ADMIN_KEY = 'test-app-updates-admin-key-2026';

const db: DbExecutor = {
  async query() {
    return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] };
  },
  async end() {}
};

const sent: Array<Record<string, unknown>> = [];
const fcmService = {
  isLive: () => false,
  getAllActiveTokens: async () => ['fake-fcm-token'],
  sendAppConfigUpdated: async (
    _tokens: string[],
    params: { title: string; body: string; configVersion?: number }
  ) => {
    sent.push({ type: 'config_updated', ...params });
    return { successCount: 1, failureCount: 0, messageIds: ['mock-1'] };
  },
  sendAppUpdateAvailable: async (
    _tokens: string[],
    params: { title: string; body: string; versionCode?: number }
  ) => {
    sent.push({ type: 'app_update', ...params });
    return { successCount: 1, failureCount: 0, messageIds: ['mock-2'] };
  }
} as unknown as FcmService;

describe('Configuración remota y avisos de nueva versión', () => {
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;

  afterAll(async () => {
    if (app) await app.close();
  });

  it('publica un contrato de configuración y release válido y seguro por defecto', async () => {
    const config = await readAppConfig();
    expect(AppConfigSchema.safeParse(config).success).toBe(true);
    expect(config.configVersion).toBeGreaterThan(0);
    expect(config.values.maintenanceBanner.enabled).toBe(false);

    const update = await readAppUpdate();
    // El contrato es seguro tanto con APK publicado como sin él: `available`
    // debe reflejar exclusivamente la existencia real del archivo.
    const release = await readAppRelease();
    const apkPath = path.join(publicDir, 'downloads', release.apkFile);
    if (existsSync(apkPath)) {
      const realSha = createHash('sha256').update(readFileSync(apkPath)).digest('hex');
      expect(update.available).toBe(true);
      expect(update.sha256).toBe(realSha);
    } else {
      expect(update.available).toBe(false);
      expect(update.sha256).toBe('');
    }
    expect(update.apkUrl).toMatch(/^\/downloads\/[^/]+\.apk$/);
    expect(typeof update.mandatory).toBe('boolean');
  });

  it('rechaza nombres de APK con traversal y fija los tipos FCM compartidos', () => {
    expect(
      AppReleaseSchema.safeParse({
        versionCode: 2,
        versionName: '0.2.0',
        apkFile: '../../malicioso.apk',
        releaseNotes: '',
        mandatory: false
      }).success
    ).toBe(false);
    expect(NOTIFICATION_TYPES).toContain('APP_CONFIG_UPDATED');
    expect(NOTIFICATION_TYPES).toContain('APP_UPDATE_AVAILABLE');
    expect(NOTIFICATION_FCM_TYPE.APP_CONFIG_UPDATED).toBe('config_updated');
    expect(NOTIFICATION_FCM_TYPE.APP_UPDATE_AVAILABLE).toBe('app_update');
  });

  it('expone /v1/app/config y /v1/app/update sin autenticación y enriquece /v1/app/version', async () => {
    app = await buildApp({ db, fcmService, env: { ADMIN_API_KEY: ADMIN_KEY } });
    await app.ready();

    const configRes = await app.inject({ method: 'GET', url: '/v1/app/config' });
    expect(configRes.statusCode).toBe(200);
    expect(configRes.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(configRes.body).values.maintenanceBanner.enabled).toBe(false);

    const updateRes = await app.inject({ method: 'GET', url: '/v1/app/update' });
    expect(updateRes.statusCode).toBe(200);
    expect(JSON.parse(updateRes.body)).toHaveProperty('available');

    const versionRes = await app.inject({ method: 'GET', url: '/v1/app/version' });
    expect(versionRes.statusCode).toBe(200);
    const version = JSON.parse(versionRes.body);
    // Contrato histórico intacto (Splash y cargas k6).
    expect(version.minVersion).toBe('1.0.0');
    expect(version.minVersionCode).toBe(1);
    expect(version.forceUpdate).toBe(false);
    expect(version.updateUrl).toContain('play.google.com');
    // Campos nuevos aditivos.
    expect(version.configVersion).toBeGreaterThan(0);
    expect(version.update).toHaveProperty('sha256');
    expect(version.update).toHaveProperty('apkUrl');
  });

  it('el broadcast exige clave admin, valida el body y envía el tipo correcto', async () => {
    if (!app) throw new Error('app no inicializada');

    const unauthorized = await app.inject({
      method: 'POST',
      url: '/v1/ops/app/notify',
      payload: { type: 'config_updated', title: 'Aviso', message: 'Mantenimiento' }
    });
    expect(unauthorized.statusCode).toBe(401);

    const admin = await loginAdminAsCookie(app, ADMIN_KEY);
    const invalid = await app.inject({
      method: 'POST',
      url: '/v1/ops/app/notify',
      headers: admin.headers(),
      payload: { type: 'otro', title: 'Aviso', message: 'Mantenimiento' }
    });
    expect(invalid.statusCode).toBe(400);

    const configNotify = await app.inject({
      method: 'POST',
      url: '/v1/ops/app/notify',
      headers: admin.headers(),
      payload: { type: 'config_updated', title: 'Aviso', message: 'Mantenimiento' }
    });
    expect(configNotify.statusCode).toBe(200);
    expect(JSON.parse(configNotify.body)).toMatchObject({
      type: 'config_updated',
      channelId: 'direct_message_channel',
      recipients: 1,
      successCount: 1,
      live: false
    });
    expect(sent.at(-1)).toMatchObject({ type: 'config_updated' });

    const updateNotify = await app.inject({
      method: 'POST',
      url: '/v1/ops/app/notify',
      headers: admin.headers(),
      payload: { type: 'app_update', title: 'Nueva versión', message: 'Ya disponible' }
    });
    expect(updateNotify.statusCode).toBe(200);
    expect(JSON.parse(updateNotify.body).type).toBe('app_update');
    expect(sent.at(-1)).toMatchObject({ type: 'app_update' });
  });

  it('excluye de robots.txt los JSON internos y los APK', () => {
    const robots = readFileSync(`${publicDir}robots.txt`, 'utf8');
    expect(robots).toContain('Disallow: /app-config.json');
    expect(robots).toContain('Disallow: /app-release.json');
    expect(robots).toContain('Disallow: /downloads/');
  });
});
