import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createPgPool, runMigrations, type DbExecutor } from '../src/db/pool.js';
import { loginAdminAsCookie } from './helpers/adminSession.js';

const TEST_ADMIN_KEY = 'test-admin-key-app-support-reports';

function resolveTestDatabaseUrl(): string | undefined {
  if (process.env.PG_TEST_URL || process.env.DATABASE_URL) {
    return process.env.PG_TEST_URL ?? process.env.DATABASE_URL;
  }
  for (const filename of ['.env', '.env.example']) {
    const filePath = join(process.cwd(), filename);
    if (existsSync(filePath)) {
      const content = readFileSync(filePath, 'utf8');
      const pgTestMatch = content.match(/^PG_TEST_URL=(.+)$/m);
      if (pgTestMatch?.[1]) return pgTestMatch[1].trim();
      const dbUrlMatch = content.match(/^DATABASE_URL=(.+)$/m);
      if (dbUrlMatch?.[1]) return dbUrlMatch[1].trim();
    }
  }
  return undefined;
}

async function createTestDb(): Promise<DbExecutor> {
  const pool = createPgPool(resolveTestDatabaseUrl());
  await pool.query('SELECT 1');
  await runMigrations(pool);
  await pool.query(`
    TRUNCATE TABLE
      support_reports,
      rate_limit_events,
      refresh_tokens,
      users
    RESTART IDENTITY CASCADE;
  `);
  return pool;
}

describe('Reportes de la app visibles en /admin', () => {
  let app: FastifyInstance;
  let db: DbExecutor;
  let accessToken: string;
  let reportId: string;

  const validWebpBuffer = Buffer.from(
    '52494646240000005745425056503820180000003001009d012a0100010002003425a400037000fe00',
    'hex'
  );

  beforeAll(async () => {
    db = await createTestDb();
    app = await buildApp({ db, env: { ...process.env, ADMIN_API_KEY: TEST_ADMIN_KEY } });
    await app.ready();

    const login = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: {
        email: 'reportes.app@rutabikersync.com',
        displayName: 'Piloto Reportes',
        countryCode: 'VE',
        acceptedTermsAndConvivencia: true
      }
    });
    expect(login.statusCode).toBe(200);
    accessToken = login.json().accessToken as string;

    const submitted = await app.inject({
      method: 'POST',
      url: '/v1/support/report',
      headers: { authorization: `Bearer ${accessToken}` },
      payload: {
        subject: 'Pantalla negra al iniciar rodada',
        message: 'La app queda en pantalla negra después de emparejar el casco.',
        screenshotBase64: validWebpBuffer.toString('base64')
      }
    });
    expect(submitted.statusCode).toBe(201);
    reportId = submitted.json().reportId as string;
  });

  afterAll(async () => {
    if (app) await app.close();
    if (db) await (db.end ? db.end() : (db.close ? db.close() : undefined));
  });

  it('1. protege el listado admin de reportes de la app', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/admin/support/reports/app'
    });
    expect(res.statusCode).toBe(401);
  });

  it('2. el reporte enviado por la app aparece en el listado /admin', async () => {
    const admin = await loginAdminAsCookie(app, TEST_ADMIN_KEY);
    const res = await app.inject({
      method: 'GET',
      url: '/v1/admin/support/reports/app?status=open',
      headers: admin.headers()
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBeGreaterThanOrEqual(1);
    const report = body.reports.find((r: { id: string }) => r.id === reportId);
    expect(report).toBeDefined();
    expect(report.subject).toBe('Pantalla negra al iniciar rodada');
    expect(report.message).toContain('pantalla negra');
    expect(report.hasScreenshot).toBe(true);
    expect(report.userName).toBe('Piloto Reportes');
  });

  it('3. descarga la captura adjunta con clave admin', async () => {
    const admin = await loginAdminAsCookie(app, TEST_ADMIN_KEY);
    const res = await app.inject({
      method: 'GET',
      url: `/v1/admin/support/reports/app/${reportId}/screenshot`,
      headers: admin.headers()
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('image/webp');
    expect(res.rawPayload).toEqual(validWebpBuffer);
  });

  it('4. actualiza el estado del reporte desde /admin', async () => {
    const admin = await loginAdminAsCookie(app, TEST_ADMIN_KEY);
    const res = await app.inject({
      method: 'PATCH',
      url: `/v1/admin/support/reports/app/${reportId}/status`,
      headers: admin.headers(),
      payload: { status: 'in_progress' }
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ success: true, status: 'in_progress' });

    const listRes = await app.inject({
      method: 'GET',
      url: '/v1/admin/support/reports/app?status=in_progress',
      headers: admin.headers()
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().reports.some((r: { id: string }) => r.id === reportId)).toBe(true);
  });

  it('5. rechaza estados inválidos al actualizar un reporte', async () => {
    const admin = await loginAdminAsCookie(app, TEST_ADMIN_KEY);
    const res = await app.inject({
      method: 'PATCH',
      url: `/v1/admin/support/reports/app/${reportId}/status`,
      headers: admin.headers(),
      payload: { status: 'archivado_para_siempre' }
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toHaveProperty('error', 'INVALID_STATUS');
  });
});
