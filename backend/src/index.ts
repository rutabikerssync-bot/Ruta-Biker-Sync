import 'dotenv/config';
import { pool, runMigrations, type DbExecutor } from './db/pool.js';
import { buildApp } from './app.js';
import { startRgpdPurgeCron } from './jobs/rgpdPurgeJob.js';

try {
  await pool.query('SELECT 1');
  await runMigrations(pool);
} catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  console.error('❌ PostgreSQL no disponible; el backend no iniciará en modo degradado.', message);
  await pool.end().catch(() => undefined);
  throw err;
}

const db: DbExecutor = pool;
const purgeTimer = startRgpdPurgeCron(pool);
purgeTimer.unref?.();
console.log('✅ Base de datos PostgreSQL conectada y migraciones aplicadas.');
console.log('🧹 Cron de Purga RGPD (24h) iniciado.');

const app = await buildApp({ db, logger: false });
const port = Number(process.env.PORT ?? 3000);
await app.listen({ port, host: '0.0.0.0' });

let shuttingDown = false;
const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n🛑 Recibida señal ${signal}; cerrando servidor ordenadamente...`);
  clearInterval(purgeTimer);
  try {
    await app.close();
  } catch (err) {
    console.error('[shutdown] Error cerrando Fastify:', err);
  }
  try {
    await pool.end();
  } catch (err) {
    console.error('[shutdown] Error cerrando pg.Pool:', err);
  }
  process.exit(0);
};

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

console.log(`\n======================================================`);
console.log(`🚀 Servidor Ruta Biker Sync activo en http://localhost:${port}`);
console.log(`🏍️ Panel Backoffice activo en http://localhost:${port}/soportAdminrbs`);
console.log(`======================================================\n`);
