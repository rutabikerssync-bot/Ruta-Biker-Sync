# Fastify y `pg.Pool`

Fecha: 2026-11-29. Diagnóstico inicial sobre `backend/src`, `backend/scripts` y `backend/test`, con registro de las mejoras P1, P2, P5, P3 y P4 aplicadas y verificadas.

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
| `app.ts` cierre de rodada | Cierre de rodada | 3–4 + badges → **6 fijos (P3)** |
| `lib/clubDecisions.ts` listado de decisiones | Listado de decisiones | 3 por decisión → **1 total (P3)** |
| `app.ts` notificaciones + `lib/fcm.ts` | Notificaciones | 2 por destinatario → **1 total (P3)** |
| `app.ts` rescatistas cercanos | Rescatistas cercanos | 1 por rescatista → **1 total (P3)** |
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
| 3 (P3) | Batch de N+1 | **Aplicado** (ver §11) |
| 4 (P4) | `LIMIT` + cursor | Pendiente en esta fase |
| 5 (P5) | Tipar `connect()` en `DbExecutor` | **Aplicado** (ver §9) |
| 6 | Tests de regresión de queries por request | **Aplicado para P3** (ver §11); se ampliará con P4 |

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

En ese momento P3 y P4 seguían pendientes; P3 se aplicó después (§11) y P4 se aplicó al cierre (§12). GATT, cifrado, `HeartbeatFrame`, voz y lógica de liderazgo (`group_leaders`, `canPublishClubRoute`) permanecen intactos.

## 11. Registro P3 — batches N+1

**Cambios:**

| Bucle anterior | Reescritura | Archivo |
|---|---|---|
| Cierre de rodada: N actualizaciones de telemetría | `UPDATE … FROM unnest($1::uuid[], $2::boolean[], $3::numeric[])` | `lib/rideCloseBatches.ts` |
| Cierre de rodada: N actualizaciones de `counted_for_rank` + tope diario | 1 consulta de tope diario (`ANY`) + 1 `UPDATE … RETURNING` | `lib/rideCloseBatches.ts` |
| Cierre de rodada: 2N consultas de `rank_progress` | 1 `SELECT … ANY` + 1 `INSERT … SELECT FROM unnest … ON CONFLICT` | `lib/rideCloseBatches.ts` |
| Cierre de rodada: hasta ~15N inserciones de badges | 1 `INSERT … SELECT FROM unnest($1::uuid[], $2::text[], $3::uuid[])` | `lib/rideCloseBatches.ts` |
| Notificaciones: 2 consultas por destinatario | 1 consulta con CTE `requested/latest_consent/allowed` | `lib/fcm.ts` (`getActiveTokensByUsers`) |
| SOS cercano: 1 consulta por rescatista | 1 consulta `WHERE user_id = ANY($1::uuid[])` | `lib/fcm.ts` (`getTokensByUsers`) |
| Decisiones: 3 consultas por decisión | 1 consulta con CTEs `visible/eligible/receipts/tallies` | `lib/clubDecisions.ts` |

`app.ts` conserva la semántica de XP, racha y motivo R6.6 del trigger; el CTE `eligible` replica `countEligibleVoters` sin cambiar la lógica de `group_leaders`. El fallback individual del `UPDATE` masivo solo se ejecuta si el trigger rechaza una fila no prevista.

**Prueba:** `backend/test/p3_batch_queries.test.ts` (8 tests, 9 ms) usa un `DbExecutor` que cuenta consultas:

- FCM: 6 usuarios → 1 consulta; 5 usuarios sin consent filter → 1; `getActiveTokensForUser` → 1.
- Decisiones: 5 decisiones → 4 consultas fijas (3 de audiencias + 1 de decisiones), frente a 18 antes.
- Cierre: 8 telemetría → 1; 6 participantes → 2 (tope + conteo) con el motivo exacto `R6.6: … máximo de 3 rodadas válidas en el día 2026-10-24`; 7 usuarios → 1 lectura y 1 escritura de `rank_progress`; 6 usuarios → 1 inserción de badges.

**Verificación funcional:** 8 archivos / 49 tests en verde: `p3_batch_queries`, `phase3_rides_manifest`, `phase6_gamification`, `phase7_hardening_backend`, `club_custom_roles_decisions`, `phase7_fcm_notifications`, `phase7_sos_radar`, `phase7_sos_mesh_bridge`. `npm run typecheck` limpio.

Dos correcciones detectadas por esos tests y resueltas antes del commit: `EXCLUDED` debe usar nombres de columna destino (`xp`, no el alias `earned_xp`), y el total de km para badges debe sumar `distanceKm` al valor previo (la consulta antigua releía la fila ya actualizada).

## 12. Registro P4 — `LIMIT`, tope y keyset

**Helper nuevo:** `backend/src/lib/pagination.ts`

- `DEFAULT_LIST_LIMIT = 50`, `MAX_LIST_LIMIT = 200`.
- `parseListLimit`: ausente o `NaN` → 50; cero/negativo → 1; >200 → 200. `parseListOffset`: nunca negativo.
- `encodeKeysetCursor` / `parseKeysetCursor`: JSON con clave de ordenación codificado en base64url opaco; el parseo valida tipos y rechaza cursos falsificados.
- `listLimitOf(req)`: lee `?limit=` del request de Fastify ya acotado.

**Cobertura:** ≈50 consultas de listado en `app.ts` y libs quedaron acotadas: rutas, invitaciones, votos y ballots, reportes, consentimientos (GET/POST/export), SOS nearby, `/v1/users/me/export`, suscripciones, credenciales, revocaciones, certificaciones, padrinos, roster de rodada, gamificación, vault, tablero público y join-requests. En libs: `getAdminGroupDetails`, `getSupportTicketDetails`, `listAllPromoBannersAdmin`, `listCustomRoles`, `listVisibleDecisionsForUser`, `resolveClubRouteManifest` y `rideLifecycleRoutes`. Las listas internas que no exponen query param usan el default 50; las que lo exponen respetan 1…200. Se dejó intacta la consulta de evaluación de líderes en `subscriptions.ts` por el invariante de liderazgo.

**Keyset sin `OFFSET`:**

- `/v1/groups/:id/members`: `nextCursor` para miembros y `leadersNextCursor` para la directiva; orden `COALESCE(fecha,'infinity'), user_id` con predicado `>`. Se proyectan las fechas como `::text` para conservar los microsegundos de PostgreSQL en el cursor.
- `/v1/routes/:id/rsvps`: `nextCursor` con el mismo esquema; `COALESCE(responded_at,'infinity')` conserva `NULLS LAST`. El resumen (`count(*)`) sigue siendo global, no de la página.

**Autorización y payloads firmados:** en `/v1/rides/:id/manifest` y en el roster de rodada se añadió una comprobación de pertenencia independiente (`LIMIT 1`) para que un participante fuera de la primera página no reciba un 403. El contenido firmado no cambia de semántica; solo se acota la lista incluida.

**Verificación:**

| Comando | Resultado |
|---|---|
| `npm run typecheck` | Sin errores |
| `PG_TEST_URL=…/rbs_test npm test` | **41 archivos, 250 tests en verde**, 98,11 s |
| `npx vitest run test/p4_list_limits.test.ts` | **7 tests en verde** (default/tope/`NaN`/negativo, `offset`, roundtrip base64url, límites en admin y decisiones, paginación HTTP real en los dos keyset) |
| `git show --stat` | commits atómicos; sin `amend` ni `push` |

**`EXPLAIN ANALYZE` antes/después** (PostgreSQL 16.15 sobre `rbs_test`, esquema temporal `p34_explain` con 200.000 RSVP y 50 usuarios × 3 tokens):

| Consulta | Antes | Después |
|---|---|---|
| Listado de RSVPs sin `LIMIT` → `LIMIT 50` | 24,598 ms · 200.000 filas · `Index Scan` | 0,029 ms · 50 filas · `Limit > Index Scan` |
| Página 2 con keyset (sin `OFFSET`) | barrido previo con `OFFSET` | 0,033 ms · 50 filas · `Limit > Index Scan` |
| FCM: 50 consultas unitarias → 1 consulta `= ANY(uuid[])` | 0,589 ms acumulados · 50 viajes | 0,065 ms · 1 viaje · 150 filas |
| FCM: tiempo de pared incluyendo viajes de red | 20,82 ms | 1,56 ms |

El índice de expresión `(route_id, (COALESCE(responded_at,'infinity'::timestamptz)), user_id)` existió solo en el esquema de medición; es una recomendación, no se añadió a `0032_query_indexes.sql`. Sin él, `LIMIT` reduce las filas transferidas pero el plan todavía necesita ordenar con `Seq Scan`.

**Estabilización P1:** el test de `query_timeout` usaba `pg_sleep(21)`, que en esta máquina a veces terminaba antes del temporizador de 20 s. Se cambió a `pg_sleep(30)` (timeout de suite 45 s) en el commit `d90f97c`, separado de P4.

### Tabla final de entrega

| Tarea | Archivo | Cambio | Test |
|---|---|---|---|
| P1 | `backend/src/db/pool.ts` | `statement_timeout=15000`, `query_timeout=20000` | `test/pool_timeouts.test.ts` (3) |
| P2 | `backend/src/index.ts`, `modules/groups/tier.ts` | pool singleton; `DbExecutor` inyectado | `test/runtime_single_pool.test.ts` (3) |
| P5 | `backend/src/db/pool.ts` | `connect?(): Promise<Client>` y `RlsDbExecutor` sin casts | `test/rls_connect_typing.test.ts` (4) |
| P3 | `lib/rideCloseBatches.ts`, `lib/fcm.ts`, `lib/clubDecisions.ts`, `app.ts` | bucles N+1 → lotes fijos con `ANY`/`unnest` | `test/p3_batch_queries.test.ts` (8) |
| P4 | `lib/pagination.ts`, `app.ts`, `lib/admin.ts`, `lib/clubDecisions.ts`, `lib/clubRouteManifest.ts`, `lib/promoBanners.ts`, `lib/rideLifecycleRoutes.ts` | `LIMIT` 50/200 con `?limit`; keyset sin `OFFSET` | `test/p4_list_limits.test.ts` (7) |
| Verificación | — | `npm test`: 41 archivos / 250 tests; typecheck limpio | `git show --stat` en cada commit |

**Commits:** `35fdf4c` (P1), `e68b5ad` (P2), `bc50621` (P5), `d1b3f89` (documentación P1/P2/P5), `62e93d8` (P3), `d90f97c` (estabilización del test P1), `bfdd1d1` (P4: implementación + tests), `959cb03` (documentación P4) y un commit correctivo de documentación. Sin `amend` ni `push`.
