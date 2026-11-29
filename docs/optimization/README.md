# Optimización PostgreSQL / Fastify — evidencia antes/después

Fecha: 2026-11-29. Alcance: solo lectura sobre el código de producción; toda la medición se hizo en una base **aislada** (`rbs_bench`). No se modificó `postgresql.conf` de PostgreSQL 17 de Windows ni datos de producción.

## 1. Entorno de medición

| Item | Valor |
|---|---|
| Motor | PostgreSQL 16.15 (WSL Ubuntu, clúster `16/main`, puerto 5433) |
| Rol de medición | `rbs` — `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOBYPASSRLS` |
| Base | `rbs_bench` (creada solo para benchmark; **no se commitea ni se usa en producción**) |
| Esquema | Los archivos `0001`–`0031` de `backend/src/db/migrations/` aplicados en orden → 48 tablas, 106 índices; sobre ese estado se crearon los candidatos de `0032` |
| RAM / CPU | 7.8 GiB / 4 cores |
| Configuración | Ver [`postgresql_config.md`](postgresql_config.md) |

### Dataset sintético etiquetado

Generado con `generate_series` en `rbs_bench`. Prefijos: `bench_user_*`, `Bench Club N`, `ruta-bench-*`, `slug-bench-*`. **No son datos reales ni de producción.**

| Tabla | Filas | Tabla | Filas |
|---|---:|---|---:|
| users | 20.000 | public_ride_listings | 10.000 |
| groups | 2.000 | ephemeral_telemetry | 100.000 |
| rides | 10.000 | sos_events | 5.000 |
| club_routes | 20.000 | subscriptions | 5.000 |
| club_route_rsvps | 60.000 | support_reports / memberships | 5.000 / 20.000 |

IDs concretos usados en los EXPLAIN: `group_id=22b4eff7-…`, `leader_id=87ce7eb8-…`, `route_id=cafafc58-…`, `user_id=612474c2-…`. Se fijó `app.user_id` por sesión para ejercitar las políticas RLS reales.

## 2. Metodología (control de caché)

La primera ronda mostró mejoras que en realidad venían de `shared_buffers` caliente (Q03: `shared read=393` → `shared hit=393`). Por eso la medición final se repitió así:

1. **Fase ANTES:** `DROP INDEX` de los candidatos → `VACUUM ANALYZE` → 3 pasadas de calentamiento → `pg_stat_statements_reset()` → 12 pasadas medidas.
2. **Fase DESPUÉS:** `CREATE INDEX` → `VACUUM ANALYZE` → 3 pasadas de calentamiento → reset → 12 pasadas medidas.
3. `VACUUM` se aplicó en **ambas** fases para que el mapa de visibilidad no sesgue la comparación.
4. Métrica principal: **media de `mean_exec_time` de `pg_stat_statements`** (12 ejecuciones). Complemento: `EXPLAIN (ANALYZE, BUFFERS)` por consulta.

> Los valores sub-milisegundo están en el ruido de medición; se marcan como `≈0` y no se reclama mejora cuando la variación es menor que la dispersión.

## 3. Tabla maestra de mejoras

Fuente: `mean_exec_time` (ms) de `pg_stat_statements`, 12 iteraciones con caché caliente.

| Cambio | Antes (ms) | Después (ms) | Mejora (%) |
|---|---:|---:|---:|
| Q01 búsqueda admin usuarios (trgm + `email::text`) | 14,60 | 0,45 | **96,9 %** |
| Q02 búsqueda admin grupos (solo índices) | 3,87 | 3,96 | −2,3 % (sin mejora) |
| Q02 búsqueda admin grupos (reescritura `EXISTS`) | 3,73 | 1,28 | **65,7 %** |
| Q03 listado de países `/rodadas` | 5,35 | 5,54 | −3,6 % (sin mejora) |
| Q04 filtro por país `/rodadas` | 5,14 | 0,15 | **97,1 %** |
| Q05 `/v1/sos/nearby` | 0,12 | 0,08 | 33,3 % |
| Q06 `/v1/groups/:id/members` | 0,06 | 0,06 | 0 % (ya usaba índice) |
| Q07 `/v1/groups/:id/leaders` | 0,48 | 0,05 | **89,6 %** |
| Q08 RSVPs con RLS | 0,08 | 0,09 | −12,5 % (ruido) |
| Q09 `/v1/padrinos/:country` | 0,01 | 0,01 | 0 % (sin datos representativos) |
| Q10 `/v1/revocations` | 0,45 | <0,01 | **>99 %** |

Detalle de planes: [`diagnostico_consultas.md`](diagnostico_consultas.md) y [`indices.md`](indices.md).

## 4. Estado de aplicación

| Ámbito | Estado |
|---|---|
| Configuración PG16 (`ALTER SYSTEM`) | **Aplicada** y verificada en WSL; backups en `pg_backup/` |
| Índices en `rbs_bench` | **Aplicados** para medición |
| Migración `0032` en el repositorio | **Añadida** (`backend/src/db/migrations/0032_query_indexes.sql`) y registrada en `pool.ts` + su test; detalle en [`indices.md`](indices.md) |
| Cambios en `backend/src/lib/admin.ts` | **Aplicados**: `email::text` en `listAdminUsers` y reescritura `EXISTS` en `listAdminGroups`; ver [`consultas_optimizadas.md`](consultas_optimizadas.md) |
| Commits | Atómicos por área (docs / migración / consulta), sin `push` |

## 5. Límites conocidos

- El dataset es sintético: las mejoras % son válidas para el **plan**, no predicen latencia de producción.
- Q09 no tiene filas `tier = 'MC'` con certificación, así que su plan no es representativo; se excluye de conclusiones.
- `backend/src/app.ts` está modificado por el usuario; no se tocó.
- RLS se ejerció con `rbs` (sin `BYPASSRLS`), igual que en CI.
