import { describe, expect, it } from 'vitest';
import { loginAdminAsCookie } from './helpers/adminSession.js';
import { buildApp } from '../src/app.js';
import { issueSessionToken } from '../src/lib/auth.js';
import type { DbExecutor } from '../src/db/pool.js';

const TEST_ADMIN_KEY = 'test-support-reply-admin-key-2026';

describe('Flujo bidireccional Soporte y Sugerencias (App <-> /soportAdminrbs)', () => {
  it('permite enviar reporte desde la app, responder desde soporte y leer la respuesta en GET /v1/support/reports', async () => {
    const reports = new Map<string, {
      id: string;
      user_id: string;
      subject: string;
      message: string;
      status: string;
      admin_reply: string | null;
      replied_by: string | null;
      replied_at: string | null;
      created_at: string;
      has_screenshot: boolean;
    }>();

    const db: DbExecutor = {
      async query(sql: string, params?: unknown[]) {
        if (sql.includes('INSERT INTO support_reports')) {
          const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
          const row = {
            id,
            user_id: String(params?.[0] ?? ''),
            subject: String(params?.[1] ?? ''),
            message: String(params?.[2] ?? ''),
            status: 'open',
            admin_reply: null,
            replied_by: null,
            replied_at: null,
            created_at: '2026-12-05T00:00:00.000Z',
            has_screenshot: Boolean(params?.[3])
          };
          reports.set(id, row);
          return { rows: [row], command: 'INSERT', rowCount: 1, oid: 0, fields: [] };
        }
        if (sql.includes('UPDATE support_reports') && sql.includes('SET admin_reply = $1')) {
          const id = String(params?.[3] ?? '');
          const existing = reports.get(id);
          if (!existing) return { rows: [], command: 'UPDATE', rowCount: 0, oid: 0, fields: [] };
          existing.admin_reply = String(params?.[0] ?? '');
          existing.replied_by = String(params?.[1] ?? '');
          existing.replied_at = '2026-12-05T00:05:00.000Z';
          const nextStatus = params?.[2] as string | null;
          existing.status = nextStatus ?? (existing.status === 'open' ? 'in_progress' : existing.status);
          return { rows: [existing], command: 'UPDATE', rowCount: 1, oid: 0, fields: [] };
        }
        if (sql.includes('FROM support_reports') && sql.includes('WHERE user_id = $1')) {
          const uid = String(params?.[0] ?? '');
          const list = Array.from(reports.values()).filter((r) => r.user_id === uid);
          return { rows: list, command: 'SELECT', rowCount: list.length, oid: 0, fields: [] };
        }
        return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] };
      },
      async end() {}
    };

    const app = await buildApp({ db, env: { ADMIN_API_KEY: TEST_ADMIN_KEY } });
    await app.ready();
    try {
      const uid = '11111111-1111-4111-8111-111111111111';
      const token = issueSessionToken(uid, 'access').token;

      // 1. Piloto envía sugerencia desde la app
      const createRes = await app.inject({
        method: 'POST',
        url: '/v1/support/report',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          subject: 'Sugerencia de nueva función',
          message: 'Me gustaría ver el velocímetro transparente en el mapa.'
        }
      });
      expect(createRes.statusCode).toBe(201);
      const reportId = createRes.json().reportId as string;

      // 2. Sin clave admin, responder devuelve 401
      const unauthReply = await app.inject({
        method: 'POST',
        url: `/v1/admin/support/reports/app/${reportId}/reply`,
        payload: { reply: 'No autorizado' }
      });
      expect(unauthReply.statusCode).toBe(401);

      // 3. Soporte responde desde /soportAdminrbs con cookie HttpOnly + CSRF
      const admin = await loginAdminAsCookie(app, TEST_ADMIN_KEY);
      const replyRes = await app.inject({
        method: 'POST',
        url: `/v1/admin/support/reports/app/${reportId}/reply`,
        headers: admin.headers(),
        payload: { reply: '¡Gracias piloto! Ya quedó incluido en la versión 0.2.7.' }
      });
      expect(replyRes.statusCode).toBe(200);
      expect(replyRes.json()).toMatchObject({
        success: true,
        reportId,
        status: 'in_progress',
        adminReply: '¡Gracias piloto! Ya quedó incluido en la versión 0.2.7.'
      });

      // 4. Piloto consulta GET /v1/support/reports en su app y ve la respuesta oficial
      const listRes = await app.inject({
        method: 'GET',
        url: '/v1/support/reports',
        headers: { authorization: `Bearer ${token}` }
      });
      expect(listRes.statusCode).toBe(200);
      const list = listRes.json().reports;
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        id: reportId,
        status: 'in_progress',
        admin_reply: '¡Gracias piloto! Ya quedó incluido en la versión 0.2.7.'
      });
    } finally {
      await app.close();
    }
  });
});
