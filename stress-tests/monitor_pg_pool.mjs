/**
 * Monitor de conexiones activas a PostgreSQL durante las pruebas locales.
 * Uso: PG_TEST_URL=... SAMPLE_SECONDS=5 DURATION_SECONDS=150 node stress-tests/monitor_pg_pool.mjs
 */
import pg from '../backend/node_modules/pg/lib/index.js';
import { appendFile } from 'node:fs/promises';

const url = process.env.PG_TEST_URL;
if (!url) throw new Error('PG_TEST_URL es obligatoria');
const interval = Number(process.env.SAMPLE_SECONDS || 5);
const duration = Number(process.env.DURATION_SECONDS || 150);
const out = process.env.OUT_FILE || 'stress-tests/pg_pool_monitor.log';

const pool = new pg.Pool({ connectionString: url, max: 2 });
const started = Date.now();

function line(values) {
  return values.map((v) => String(v ?? '')).join(',');
}

await appendFile(out, line(['timestamp', 'total_connections', 'active', 'idle_in_transaction', 'idle', 'local_backend_connections']) + '\n');

try {
  while (Date.now() - started < duration * 1000) {
    const res = await pool.query(`
      SELECT count(*)::int AS total,
             count(*) FILTER (WHERE state = 'active')::int AS active,
             count(*) FILTER (WHERE state = 'idle in transaction')::int AS idle_tx,
             count(*) FILTER (WHERE state = 'idle')::int AS idle,
             count(*) FILTER (WHERE application_name LIKE 'rbs-%')::int AS rbs
      FROM pg_stat_activity
      WHERE datname = current_database()
    `);
    const r = res.rows[0];
    const text = line([new Date().toISOString(), r.total, r.active, r.idle_tx, r.idle, r.rbs]);
    process.stdout.write(text + '\n');
    await appendFile(out, text + '\n');
    await new Promise((resolve) => setTimeout(resolve, interval * 1000));
  }
} finally {
  await pool.end();
}
