import type { PoolClient } from 'pg';
import type { RlsDbExecutor } from './pool.js';

/**
 * Ejecuta `fn` con la identidad del usuario inyectada en la sesión de PostgreSQL.
 *
 * `app.user_id` se fija con `set_config(..., true)`: el valor es LOCAL a la
 * transacción, por lo que se elimina al hacer COMMIT/ROLLBACK y la conexión
 * vuelve al pool sin identidad residual. Si ROLLBACK falla (p. ej. conexión
 * rota o timeout), se destruye el cliente (`client.release(true)`) para no
 * devolver una conexión sucia o en transacción abierta al pool.
 */
export async function withUserDb<T>(
  pool: RlsDbExecutor,
  uid: string,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  let destroyClient = false;
  try {
    await client.query('BEGIN');
    await client.query('SELECT set_config($1, $2, true)', ['app.user_id', uid]);
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      destroyClient = true;
    }
    throw error;
  } finally {
    client.release(destroyClient);
  }
}
