# Fastify y `pg.Pool`

Fecha: 2026-11-29. Diagnóstico inicial sobre `backend/src`, `backend/scripts` y `backend/test`, con registro posterior de las mejoras P1, P2 y P5 aplicadas. P3 y P4 quedan diferidos a una fase posterior.

## 1. Configuración actual del pool

| Ubicación | Valor |
|---|---|
| `backend/src/db/pool.ts:49` | `createPgPool(connectionString?)` — única fábrica en `src` |
| `pool.ts:51-52` | `DATABASE_URL` / `PG_TEST_URL`; fallback `rbs` o `rbs_test` según `VITEST` |
| `pool.ts:64-80` | `max: 50`, `min: 5`, `idleTimeoutMillis: 30000`, `connectionTimeoutMillis: 5000`, `statement_timeout: 15000`, `query_timeout: 20000` |
| `pool.ts:84-88` | `pool.on('error', …)` para clientes idle |
| `pool.ts:96` | `export const pool = createPgPool()` — singleton creado al importar |
| `backend/src/index.ts:2,6` | Tras P2: importa el singleton `pool` de `db/pool.js`; ya no llama a `createPgPool()` |
| `index.ts:14-19` | Se inyecta al app con `buildApp({ db: pool, logger: false })` |
| `app.ts:520-534` | `buildApp({ db, … })` mantiene `db` en closure; todas las rutas usan `await db.query(...)` |
| `app.ts:2022-2029` | Tras P5: `getRlsPool()` usa el type guard `isRlsDbExecutor()` y devuelve `RlsDbExecutor \| null` sin casts |
| `withUserDb.ts:16-19` | `pool.connect()` + `set_config('app.user_id', uid, true)` + `release()` |

### Observaciones

1. **Dos pools reales en Runtime (diagnóstico inicial; P2 aplicado)**: el singleton de `pool.ts` y el de `index.ts`. `max=50` cada uno → hasta 100 conexiones, igual que `max_connections=100` del servidor. Además, `modules/groups/tier.ts` usaba el singleton por defecto en vez del `db` inyectado, por lo que los tests con fake `db` no interceptaban ese módulo. Tras P2, `index.ts` reutiliza el singleton y `tier.ts` exige `db: DbExecutor`.
2. **Sin `statement_timeout` ni `query_timeout` (diagnóstico inicial; P1 aplicado)**: una consulta con N+1 o un `Seq Scan` grande puede ocupar un cliente indefinidamente; con `connectionTimeoutMillis=5000` los demás requests empiezan a fallar. Se añadió `statement_timeout: 15000` (servidor) y `query_timeout: 20000` (cliente `pg`).
3. `DbExecutor` solo exponía `query`/`end`; por eso `getRlsPool()` necesitaba un cast (diagnóstico inicial; P5 aplicado). Ahora declara `connect?(): Promise<Client>` y `RlsDbExecutor` refina el retorno a `Promise<PoolClient>`.
4. Scripts fuera de `src` (`seed_live.js:3`, `test_pg.js:6`, `test_pg_win.js:2`, `update_logo_db.js:4`) crean `new Pool(...)` sin `max`/timeouts; son herramientas de desarrollo, no Runtime.

## 2. N+1 con mayor impacto

| Ubicación | Patrón | Consultas por elemento |
|---|---|---:|
| `app.ts:5744-5827` | Cierre de rodada | 3–4 + badges |
| `lib/clubDecisions.ts:307-320` | Listado de decisiones | 3 |
| `app.ts:3936-3961` + `lib/fcm.ts:104,116` | Notificaciones | 2 por destinatario |
| `app.ts:4204-4209` | Rescatistas cercanos | 1 por rescatista |
| `app.ts:4695` / `4871` + `subscriptions.ts:365` | Reconciliación RTDN | 2 lecturas + hasta 4 escrituras por grupo |
| `app.ts:5330` / `5713` | Participantes | 1 |
| `app.ts:7134,7161` | Hitos de millaje/racha | 1 por hito (arrays fijos) |

Detalle y propuestas de reescritura en [`consultas_optimizadas.md §4`](consultas_optimizadas.md).

## 3. Listas sin límite y paginación

- 40+ endpoints devuelven listas sin `LIMIT` (inventario en `diagnostico_consultas.md §4`). Los más sensibles por volumen: `/v1/groups/:id/members`, `/v1/routes/:id/rsvps`, `/v1/revocations`, `/v1/credentials`, `/v1/sos/nearby`, `/v1/users/me/export`.
- `listAdminGroups` (`admin.ts:388`), `listAdminUsers` (`admin.ts:574`), `listAppSupportReports` (`admin.ts:916`) y `listSupportTickets` (`admin.ts:752`) usan `LIMIT … OFFSET …` más un `COUNT(*)` paralelo. `app.ts:6097` no impone tope superior al `limit` recibido.
- Recomendación: `keyset pagination` (`WHERE (created_at, id) < ($cursor, $id)`) con `LIMIT` acotado; mantiene estabilidad bajo escrituras concurrentes y evita el `COUNT(*)` en cada página.

## 4. Relación con la configuración de PostgreSQL

| Parámetro PG | Valor | Efecto en Fastify |
|---|---|---|
| `max_connections` | 100 | Límite del servidor; antes dos pools de `max=50` lo agotaban, ahora solo uno |
| `connectionTimeoutMillis` | 5000 | Sin los timeouts nuevos, el pool podía agotarse antes de que fallara la consulta lenta |
| `statement_timeout` | 15000 | PostgreSQL cancela a los 15s (código `57014`) |
| `query_timeout` | 20000 | `pg` cancela al cliente a los 20s si el servidor no respondió |
| `idleTimeoutMillis` | 30000 | 5 conexiones `min` por pool permanecen abiertas |
| `shared_buffers` | 2 GB | Buffers calientes: Q03 pasó de `shared read=393` a `shared hit=393` |

## 5. Recomendaciones priorizadas

| Prioridad | Acción | Archivo |
|---|---|---|
| 1 | `statement_timeout` / `query_timeout` | `db/pool.ts` |
| 2 | Un solo pool inyectado; eliminar el singleton implícito en `groups/tier.ts` | `index.ts`, `db/pool.ts`, `modules/groups/tier.ts` |
| 3 | Batch de N+1 con `unnest` / `ANY` | `app.ts`, `lib/fcm.ts`, `lib/clubDecisions.ts` |
| 4 | `LIMIT` por defecto + cursor en listas grandes | `app.ts`, `lib/admin.ts` |
| 5 | Tipar `connect()` en `DbExecutor` para evitar el cast de `getRlsPool()` | `db/pool.ts`, `app.ts` |
| 6 | Añadir tests de regresión que midan número de queries por request | `backend/test/` |

## 6. Estado de ejecución

| Prioridad | Acción | Estado |
|---|---|---|
| 1 (P1) | `statement_timeout` / `query_timeout` | **Aplicado** (ver §7) |
| 2 (P2) | Un solo pool inyectado | **Aplicado** (ver §8) |
| 3 (P3) | Batch de N+1 | **Diferido** (fase posterior) |
| 4 (P4) | `LIMIT` + cursor | **Diferido** (fase posterior) |
| 5 (P5) | Tipar `connect()` en `DbExecutor` | **Aplicado** (ver §9) |
| 6 | Tests de regresión de queries por request | **Diferido** junto con P3/P4 |

## 7. Registro P1 — timeouts

**Cambio:** `backend/src/db/pool.ts` añade `statement_timeout: 15000` y `query_timeout: 20000` a `PoolConfig`.

**Prueba:** `backend/test/pool_timeouts.test.ts` (3 tests):

1. `SHOW statement_timeout` devuelve `15s` y `pool.options` expone `15000`/`20000`.
2. `SELECT pg_sleep(16)` termina con error `57014` a los ~16,4 s (servidor).
3. Con `SET statement_timeout = 0` en la sesión, `SELECT pg_sleep(21)` termina con `Query read timeout` a los ~20,0 s (cliente `pg`).

Tiempo total del archivo: 36,7 s. Sin este test, la configuración podría quedar activa pero no verificada en los dos caminos (servidor y cliente).

## 8. Registro P2 — pool único

**Cambio:**
- `backend/src/index.ts`: importa el singleton `pool` de `db/pool.js` y elimina la segunda llamada a `createPgPool()`.
- `backend/src/modules/groups/tier.ts`: `evaluateTierEligibility` y `evaluateFounderNucleus` reciben `db: DbExecutor` obligatorio; ya no importan el singleton ni usan valores por defecto. Sus dos únicos call sites en `app.ts:5080,5090` ya pasaban `db`.

**Prueba:** `backend/test/runtime_single_pool.test.ts` (3 tests):

1. `index.ts` importa `pool` y no contiene `createPgPool(`; en todo `src/` solo queda **una** llamada `createPgPool()` (el singleton).
2. `pool.options.max = 50` y `SHOW max_connections = 100` → el pool único ocupa como máximo la mitad del límite del servidor (antes dos pools podían llegar a 100).
3. Con el **mismo singleton**, `withUserDb` crea una ruta del club A visible para un miembro A, invisible para un líder B, y una consulta sin identidad devuelve 0 filas. RLS sigue activo y no hay identidad residual.

Resultado: 3 tests en 447 ms. `backend/src/app.ts` no se modificó en esta tarea.

## 9. Registro P5 — `connect()` tipado

**Cambio:**
- `backend/src/db/pool.ts`: `DbExecutor.connect?: () => Promise<Client>` y `RlsDbExecutor = Omit<DbExecutor, 'connect'> & { connect: () => Promise<PoolClient> }`. Se usa `Client` en la interfaz base porque `PoolClient extends Client` y hereda `connect(): Promise<Client>`; si se usara `PoolClient` directamente, un `PoolClient` dejaría de ser asignable a `DbExecutor`.
- `backend/src/app.ts`: eliminados `import type { Pool }`, `db as unknown as { connect?: unknown }` y `db as Pool`. `getRlsPool()` usa un type guard (`isRlsDbExecutor`) y no contiene ningún cast.
- `backend/src/db/withUserDb.ts`, `backend/src/lib/rideLifecycleRoutes.ts` y `backend/src/lib/publicRides.ts`: sus firmas pasan de `Pool` a `RlsDbExecutor`, para que el tipo del cliente transaccional sea el mismo en toda la cadena RLS.

**Prueba:** `backend/test/rls_connect_typing.test.ts` (4 tests):

1. El código contiene `connect?(): Promise<Client>` y la especialización con `Promise<PoolClient>`.
2. `app.ts` ya no contiene `as unknown as {…connect…}`, `db as Pool` ni `db as RlsDbExecutor`; `getRlsPool()` usa el type guard.
3. Un `DbExecutor` sin `connect()` hace que `/v1/routes/:id/roster` responda `503 DB_UNAVAILABLE`.
4. Un `DbExecutor` con `connect()` tipado llega a la ruta RLS y responde `404 ROUTE_NOT_FOUND` con el fake client.

Además, `npm run typecheck` pasa sin errores. Resultado: 4 tests en 145 ms.

## 10. Verificación final

| Comando | Resultado |
|---|---|
| `PG_TEST_URL=…/rbs_test npm test` | **39 archivos, 235 tests en verde**; duración 89,4 s (incluye los 36,4 s de los timeouts) |
| `npm run typecheck` | Sin errores |
| `git show --stat` | Ejecutado en los 3 commits atómicos; sin `amend` ni `push` |

No se modificaron P3 (batches N+1) ni P4 (`LIMIT`/cursor), que quedan para la fase posterior. GATT, cifrado, `HeartbeatFrame`, voz y lógica de liderazgo (`group_leaders`, `canPublishClubRoute`) permanecen intactos.
