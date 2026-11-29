# Diagnóstico de consultas (antes)

Fecha: 2026-11-29. Datos: `rbs_bench`, dataset sintético etiquetado, 12 pasadas con caché caliente. Ver metodología en [`README.md`](README.md).

## 1. Top de `pg_stat_statements` (ANTES)

Ordenado por `total_exec_time`. 12 ejecuciones por consulta.

| # | Consulta (normalizada, recortada) | calls | total (ms) | media (ms) | rows |
|---:|---|---:|---:|---:|---:|
| 1 | `SELECT u.id, u.email, u.display_name … FROM users u WHERE (u.email::text ILIKE … OR u.display_name ILIKE …)` | 12 | 175,25 | **14,60** | 600 |
| 2 | `SELECT DISTINCT upper(trim(country_code)) … FROM public_ride_listings …` | 12 | 64,24 | 5,35 | 60 |
| 3 | `SELECT slug, title, starts_at … WHERE upper(trim(country_code)) = 'MX' …` | 12 | 61,64 | 5,14 | 1200 |
| 4 | `SELECT g.id, g.name … FROM groups g JOIN users u … (g.name ILIKE … OR u.email::text ILIKE …)` | 12 | 46,48 | 3,87 | 600 |
| 5 | `SELECT gl.user_id … LEFT JOIN subscriptions s ON s.user_id = gl.user_id AND s.kind = 'leader'` | 12 | 5,73 | 0,48 | 12 |
| 6 | `SELECT user_id, assigned_group_id … FROM subscriptions WHERE state IN (…) AND (… OR …)` | 12 | 5,43 | 0,45 | 0 |
| 7 | `SELECT s.id, … haversine … FROM sos_events s JOIN users u …` | 12 | 1,46 | 0,12 | 12 |
| 8 | `SELECT route_id, user_id, status … FROM club_route_rsvps WHERE route_id = …` | 12 | 0,93 | 0,08 | 36 |
| 9 | `SELECT m.id … FROM memberships m … WHERE m.group_id = …` | 12 | 0,77 | 0,06 | 120 |
| 10 | `SELECT set_config($1, $2, $3)` | 12 | 0,20 | 0,02 | 12 |
| 11 | `SELECT g.id … FROM groups g JOIN group_certifications gc …` | 12 | 0,16 | 0,01 | 0 |
| 12 | `select pg_stat_statements_reset()` | 1 | 0,08 | 0,08 | 1 |

Conclusión: el 89 % del tiempo total lo consumen Q01+Q03+Q04+Q02, todas ellas con `ILIKE` o funciones sobre columnas.

## 2. EXPLAIN (ANALYZE, BUFFERS) antes — 10 consultas críticas

Valores de `EXPLAIN ANALYZE` de la medición final (misma fuente que la tabla maestra; las medias de `pg_stat_statements` están en [`README.md`](README.md)).

| ID | Origen en código | Nodo dominante (ANTES) | Buffers | Exec (ms) |
|---|---|---|---|---:|
| Q01 | `admin.ts:545` | `Seq Scan on users` (20.000 filas), `Rows Removed by Filter: 19889` | 344 hit | 13,30 |
| Q02 | `admin.ts:338` | `Hash Join` + `Join Filter` con `OR` → `Seq Scan` en `users` y `groups` | 418 hit | 4,19 |
| Q03 | `app.ts:6822` | `Index Scan idx_public_ride_listings_country` + `HashAggregate` | 393 hit | 7,56 |
| Q04 | `app.ts:6840` | `Seq Scan`, `Rows Removed by Filter: 8000` | 393 hit | 4,64 |
| Q05 | `app.ts:4286` | `BitmapAnd` de `idx_sos_events_status_created` + `idx_sos_events_coords` | 17 read | 0,11 |
| Q06 | `app.ts:2627` | `Index Scan memberships_group_id_user_id_key` (ya eficiente) | 13 | 0,06 |
| Q07 | `app.ts:2615` | `Seq Scan on subscriptions` (5.000) dentro de `Hash Right Join` | 94 read | 0,59 |
| Q08 | `app.ts:2301` + RLS | `Index Scan` + **21 subplanes** de política RLS | 23 read | 0,25 |
| Q09 | `app.ts:5125` | `Index Scan idx_groups_tier` (0 filas: sin datos MC) | 2 | 0,02 |
| Q10 | `app.ts:5028` | `Seq Scan on subscriptions`, `Rows Removed by Filter: 5000` | 91 hit | 0,39 |

### Hallazgo RLS (Q08)

La política `rsvps_read` (`0020_ride_lifecycle.sql:20-27`) se evalúa por fila con múltiples `OR`, y `EXPLAIN` muestra `SubPlan 1/3/5/7/15/17/19/21`. Con 3 RSVPs hay 21 ejecuciones de subconsulta. El costo de **planificación** de esta consulta (6,6 ms en frío) supera al de ejecución. No se modificó la política: es seguridad y requiere revisión funcional-separada.

## 3. Patrones N+1 (`await db.query` dentro de bucle)

| Ubicación | Patrón | Impacto |
|---|---|---|
| `app.ts:5744-5827` | Cierre de rodada: 3–4 queries por participante + badges anidados | El más costoso; crece con `participants.length` |
| `lib/clubDecisions.ts:307-320` | 3 queries por decisión listada (`tallies`, `receipts`, `countEligibleVoters`) | N+1 en listado sin `LIMIT` |
| `app.ts:3936-3961` + `lib/fcm.ts:104,116` | 2 consultas por destinatario (membresía + tokens/consentimiento) | N+1 en notificaciones |
| `app.ts:4204-4209` | 1 query `fcm_tokens` por rescatista cercano | N+1 en SOS |
| `app.ts:4695` / `4871` + `lib/subscriptions.ts:365` | 2 lecturas + hasta 4 escrituras por grupo | N+1 en reconciliación RTDN |
| `app.ts:5330` / `5713` | INSERT/UPDATE por participante | N+1 evitable con `unnest` |
| `app.ts:7134,7161` | 1 INSERT por hito (arrays fijos de 10 y 5) | Acotado, pero innecesario |
| `lib/publicRides.ts:51-56` | Hasta 8 consultas de unicidad de slug | Acotado |

## 4. Listas sin `LIMIT`

Endpoints detectados (43+): `/v1/support/reports`, `/v1/groups`, `/v1/groups/:id/routes`, `/v1/routes/:id/rsvps`, `/v1/groups/:id/members`, `/v1/groups/:id/invitations`, `/v1/invitations/me`, `/v1/groups/:id/votes`, `/v1/groups/:id/reports`, `/v1/users/me/consents`, `/v1/sos/nearby`, `/v1/users/me/export`, `/v1/subscriptions/me`, `/v1/credentials`, `/v1/revocations`, `/v1/padrinos/:country`, `/v1/rides/:id/participants`, `/v1/users/:id/gamification`, `/v1/admin/promo-banners`, `/v1/vault/documents`, `/rodadas` (países), entre otros.

Paginación con `OFFSET`: `listAdminGroups` (`admin.ts:388`), `listAdminUsers` (`admin.ts:574`), `listAppSupportReports` (`admin.ts:916`), `listSupportTickets` (`admin.ts:752`), todos con `COUNT(*)` paralelo.

## 5. Predicados no sargables

| Patrón | Ubicación | Consecuencia |
|---|---|---|
| `email ILIKE '%…%' OR display_name ILIKE '%…%'` | `admin.ts:541` | `Seq Scan`; además `email` es CITEXT y `gin_trgm_ops` no aplica sin `::text` |
| `g.name ILIKE '%…%' OR u.email ILIKE '%…%'` | `admin.ts:338` | `Join Filter` no puede hacer pushdown → `Seq Scan` en ambas tablas |
| `upper(trim(country_code)) = $1` | `app.ts:6840` | Inutiliza `idx_public_ride_listings_country` (que sí es `country_code` directo) |
| `upper(trim(country_code))` en `DISTINCT` | `app.ts:6822` | Evita index-only scan si la tabla no tiene mapa de visibilidad |
| `LOWER(email) = LOWER($1)` | `app.ts:787` | Doble función sobre CITEXT (ya case-insensitive) |
| `($1 IS NULL OR col = $1 OR kind = 'leader')` | `app.ts:5032,5049` | OR con rama `NULL` → `Seq Scan` |
| `legacy_since <= … OR created_at <= …` | `app.ts:5132` | OR entre columnas de fecha |
| Haversine en `WHERE` | `app.ts:4316-4323` | Bounding box mitiga el problema; se conservó |
| 7 `COUNT(*)` globales sin filtro tenant | `admin.ts:168-261` | Analítica admin; documentado, no optimizado |

## 6. Filtrado tenant

| Consulta | Filtro | Observación |
|---|---|---|
| Grupos / rutas / decisiones / miembros | `group_id` | Correcto; RLS refuerza `club_routes` y RSVPs |
| `/v1/revocations` (`app.ts:5017`) | `groupId` **opcional** | Sin `?groupId=` devuelve datos globales |
| `/v1/community/manifest` (`lib/communityManifest.ts:71`) | **Ninguno** | `LIMIT 200`, proyección pública global (esperado) |
| `/v1/sos/nearby` (`app.ts:4286`) | Geográfico + consentimiento | Sin país/`group_id` (esperado por diseño) |
| Admin global (`admin.ts:168-261`) | **Ninguno** | Analítica administrativa |
| País | Creación de grupos, padrinos, `/rodadas`, admin groups, `founder-nucleus` | No está en el resto de endpoints |

Detalle de índices evaluados y reescrituras: [`indices.md`](indices.md) y [`consultas_optimizadas.md`](consultas_optimizadas.md).
