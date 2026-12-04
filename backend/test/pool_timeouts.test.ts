import { afterEach, describe, expect, it } from 'vitest';
import { createPgPool } from '../src/db/pool.js';

let pool: ReturnType<typeof createPgPool> | null = null;

afterEach(async () => {
  await pool?.end().catch(() => undefined);
  pool = null;
});

describe('P1 — timeouts del pg.Pool', () => {
  it('aplica statement_timeout=15s y query_timeout=20s por defecto en la conexión', async () => {
    pool = createPgPool();

    expect(pool.options.statement_timeout).toBe(15000);
    expect(pool.options.query_timeout).toBe(20000);

    const shown = await pool.query<{ statement_timeout: string }>('SHOW statement_timeout');
    expect(shown.rows[0].statement_timeout).toBe('15s');
  }, 10000);

  it('cancela por servidor una consulta que supera statement_timeout (< 1s con override)', async () => {
    pool = createPgPool(undefined, { statement_timeout: 200, query_timeout: 5000 });
    const startedAt = Date.now();

    await expect(pool.query('SELECT pg_sleep(0.8)')).rejects.toMatchObject({ code: '57014' });
    const elapsedMs = Date.now() - startedAt;
    expect(elapsedMs).toBeGreaterThanOrEqual(150);
    expect(elapsedMs).toBeLessThan(2000);
  }, 5000);

  it('cancela por cliente una consulta que supera query_timeout (< 1s con override)', async () => {
    pool = createPgPool(undefined, { statement_timeout: 5000, query_timeout: 300 });
    const client = await pool.connect();
    const startedAt = Date.now();

    try {
      // Se desactiva el timeout del servidor para que el que actúe sea el de pg.
      await client.query('SET statement_timeout = 0');
      await expect(client.query('SELECT pg_sleep(0.8)')).rejects.toThrow(/timeout/i);
      const elapsedMs = Date.now() - startedAt;
      expect(elapsedMs).toBeGreaterThanOrEqual(250);
      expect(elapsedMs).toBeLessThan(2000);
    } finally {
      client.release(true);
    }
  }, 5000);
});
