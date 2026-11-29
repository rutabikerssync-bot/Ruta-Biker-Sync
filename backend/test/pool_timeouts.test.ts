import { afterEach, describe, expect, it } from 'vitest';
import { createPgPool } from '../src/db/pool.js';

let pool: ReturnType<typeof createPgPool> | null = null;

afterEach(async () => {
  await pool?.end().catch(() => undefined);
  pool = null;
});

describe('P1 — timeouts del pg.Pool', () => {
  it('aplica statement_timeout=15s y query_timeout=20s en la conexión', async () => {
    pool = createPgPool();

    expect(pool.options.statement_timeout).toBe(15000);
    expect(pool.options.query_timeout).toBe(20000);

    const shown = await pool.query<{ statement_timeout: string }>('SHOW statement_timeout');
    expect(shown.rows[0].statement_timeout).toBe('15s');
  }, 15000);

  it('cancela por servidor una consulta que supera 15s', async () => {
    pool = createPgPool();
    const startedAt = Date.now();

    await expect(pool.query('SELECT pg_sleep(16)')).rejects.toMatchObject({ code: '57014' });
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(14000);
  }, 30000);

  it('cancela por cliente una consulta que supera 20s', async () => {
    pool = createPgPool();
    const client = await pool.connect();
    const startedAt = Date.now();

    try {
      // Se desactiva el timeout del servidor para que el que actúe sea el de pg.
      await client.query('SET statement_timeout = 0');
      await expect(client.query('SELECT pg_sleep(21)')).rejects.toThrow(/timeout/i);
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(19000);
    } finally {
      client.release();
    }
  }, 35000);
});
