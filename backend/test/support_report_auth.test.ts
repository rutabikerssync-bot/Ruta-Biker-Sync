import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createPgPool, readInitMigrationSql, type DbExecutor } from '../src/db/pool.js';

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
  await pool.query(readInitMigrationSql());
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

describe('Envío autenticado y limitado de reportes de soporte', () => {
  let app: FastifyInstance;
  let db: DbExecutor;
  let user: { userId: string; accessToken: string };

  async function login(email: string, displayName: string) {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email, displayName, countryCode: 'VE', acceptedTermsAndConvivencia: true }
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    return { userId: body.user.id as string, accessToken: body.accessToken as string };
  }

  beforeAll(async () => {
    db = await createTestDb();
    app = await buildApp({
      db,
      env: { ...process.env },
      rateLimitSupportReportMaxPerHour: 5
    });
    await app.ready();
    user = await login('reportes.auth@rutabikersync.com', 'Piloto Autenticado');
  });

  afterAll(async () => {
    if (app) await app.close();
    if (db) await (db.end ? db.end() : (db.close ? db.close() : undefined));
  });

  it('1. rechaza reportes sin sesión Bearer', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/support/report',
      payload: { subject: 'Fallo sin sesión', message: 'Este reporte debe ser rechazado.' }
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toHaveProperty('error', 'UNAUTHORIZED');
  });

  it('2. rechaza x-user-id suplantado sin token válido', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/support/report',
      headers: { 'x-user-id': user.userId },
      payload: { subject: 'Suplantación de usuario', message: 'No debe aceptarse solo con x-user-id.' }
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toHaveProperty('error', 'UNAUTHORIZED');
  });

  it('3. acepta un reporte con una sesión válida', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/support/report',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: {
        subject: 'Fallo de sincronización',
        message: 'El mapa offline no termina de descargar en el TECNO.'
      }
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ success: true, status: 'open' });
  });

  it('4. limita los reportes a 5 por hora por usuario/IP autenticado', async () => {
    const secondUser = await login('reportes.limite@rutabikersync.com', 'Piloto Límite');
    for (let i = 1; i <= 5; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/support/report',
        headers: { authorization: `Bearer ${secondUser.accessToken}` },
        payload: {
          subject: `Reporte de prueba ${i}`,
          message: `Mensaje de prueba número ${i} para validar el límite por hora.`
        }
      });
      expect(res.statusCode).toBe(201);
    }

    const blocked = await app.inject({
      method: 'POST',
      url: '/v1/support/report',
      headers: { authorization: `Bearer ${secondUser.accessToken}` },
      payload: {
        subject: 'Reporte excedido',
        message: 'Este reporte debe ser bloqueado por el límite horario.'
      }
    });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toHaveProperty('error', 'TOO_MANY_SUPPORT_REPORT_ATTEMPTS');
  });
});
