# Índices — evaluación y propuesta

Fecha: 2026-11-29. Medición en `rbs_bench` con 12 pasadas por consulta, caché caliente y `VACUUM ANALYZE` en ambas fases.

## 1. Inventario previo

- 45 sentencias `CREATE INDEX` en `backend/src/db/migrations/` (3 `UNIQUE`).
- 106 índices físicos en `rbs_bench` después de aplicar las 31 migraciones.
- 39 índices en las 13 tablas analizadas en detalle.
- RLS activo solo en `club_routes` y `club_route_rsvps` (`0017`, `0020`).

### Índice duplicado detectado (no corregido)

`backend/src/db/migrations/0002_phase2_rules.sql:42-43`:

```sql
CREATE INDEX IF NOT EXISTS idx_group_certifications_group   ON group_certifications(group_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_group_certifications_country ON group_certifications(group_id) WHERE revoked_at IS NULL;
```

Ambos tienen **la misma definición**; el sufijo `_country` es engañoso. Impacto: ~1 índice redundante, sobrecarga innecesaria en INSERT/UPDATE. **No se elimina** porque la política del trabajo prohíbe eliminar objetos sin autorización explícita. Se recomienda migración separada `0033` con `DROP INDEX idx_group_certifications_country`.

## 2. Candidatos creados en `rbs_bench` y decisión

| Índice | Consulta | Plan ANTES | Plan DESPUÉS | Decisión |
|---|---|---|---|---|
| `idx_users_email_text_trgm` `(email::text) gin_trgm_ops` | Q01 / Q02 | `Seq Scan` 14,60 ms | `Bitmap Index Scan` → 0,45 ms | **Incluido** |
| `idx_users_display_name_trgm` `display_name gin_trgm_ops` | Q01 | `Seq Scan` | `BitmapOr` con el de email | **Incluido** |
| `idx_prl_country_board_expr` `(upper(trim(country_code)), starts_at, created_at)` parcial | Q04 | `Seq Scan`, 8000 filas descartadas | `Index Scan` → 0,15 ms | **Incluido** |
| `idx_subscriptions_leader_user` `(user_id) WHERE kind='leader'` | Q07 | `Seq Scan subscriptions` | `Index Scan` → 0,05 ms | **Incluido** |
| `idx_sos_active_recent_coords` `(latitude, longitude, created_at) WHERE status='active'` | Q05 | `BitmapAnd` de 2 índices | `Index Scan` → 0,08 ms | **Incluido** |
| `idx_subscriptions_revocations` `(assigned_group_id, user_id) WHERE state IN (...)` | Q10 | `Seq Scan`, 5000 filas descartadas | `Index Scan` → <0,01 ms | **Incluido** |
| `idx_users_email_trgm` sobre `email` (CITEXT) | Q01 | — | **No usado**: `ILIKE` sobre CITEXT no resuelve a `gin_trgm_ops` (9,408 ms vs 0,314 ms con `::text`) | **Rechazado** |
| `idx_prl_country_expr_simple` `(upper(trim(country_code)))` | Q03 | — | **No usado**: el plan prefiere el existente `idx_public_ride_listings_country` en index-only scan | **Rechazado** |
| `idx_groups_name_trgm` `name gin_trgm_ops` | Q02 | — | Creado pero el plan eligió `Seq Scan` en `groups` (2.000 filas) dentro del `Hash Join` | **Rechazado** |

### Prueba aislada del problema CITEXT

```
P2 email ILIKE '%user_199%'        → Seq Scan                     9,408 ms
P3 email::text ILIKE '%user_199%'  → Bitmap Index Scan trgm       0,314 ms   (−96,7 %)
P4 groups.name ILIKE '%Club 19%'   → Bitmap Index Scan trgm       0,092 ms
```

Sin el cast en la consulta de aplicación, el índice sobre `email::text` no se usa. Por eso la migración y el cambio de `admin.ts` **deben entregarse juntos**.

## 3. Migración propuesta `0032_query_indexes.sql`

```sql
-- =============================================================================
-- Ruta Biker Sync — Migración 0032_query_indexes.sql
-- Optimización basada en EXPLAIN ANALYZE (docs/optimization/).
-- NO modifica columnas ni tablas. Solo crea una extensión e índices.
-- Requiere que backend/src/lib/admin.ts use email::text en la búsqueda ILIKE.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Q01: búsqueda de usuarios en admin. email es CITEXT; el opclass trgm
-- no aplica sobre citext, por eso el índice es sobre la expresión ::text.
CREATE INDEX IF NOT EXISTS idx_users_email_text_trgm
  ON users USING gin ((email::text) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_users_display_name_trgm
  ON users USING gin (display_name gin_trgm_ops);

-- Q04: /rodadas filtra con upper(trim(country_code)); el índice existente
-- idx_public_ride_listings_country (country_code directo) no es usable.
CREATE INDEX IF NOT EXISTS idx_prl_country_board_expr
  ON public_ride_listings
  USING btree (upper(trim(country_code)), starts_at ASC NULLS LAST, created_at DESC)
  WHERE is_public = true AND status NOT IN ('cancelled', 'completed');

-- Q07: LEFT JOIN de líderes con suscripciones tipo leader.
CREATE INDEX IF NOT EXISTS idx_subscriptions_leader_user
  ON subscriptions (user_id) WHERE kind = 'leader';

-- Q05: /v1/sos/nearby (bounding box + estado activo).
CREATE INDEX IF NOT EXISTS idx_sos_active_recent_coords
  ON sos_events (latitude, longitude, created_at) WHERE status = 'active';

-- Q10: /v1/revocations (estado + grupo opcional).
CREATE INDEX IF NOT EXISTS idx_subscriptions_revocations
  ON subscriptions (assigned_group_id, user_id)
  WHERE state IN ('refunded', 'on_hold', 'expired');
```

## 4. Impacto documentado

| Aspecto | Impacto |
|---|---|
| Esquema | **Ninguna columna ni tabla eliminada/modificada.** Solo 1 extensión + 6 índices nuevos. |
| Espacio | Índices GIN sobre `users` son los más costosos (aprox. 1–3 % del tamaño de la tabla en textos cortos). Medido en `rbs_bench`: `users` 344 páginas, índices trgm 26 páginas en el plan. |
| Escritura | 6 índices adicionales a mantener en INSERT/UPDATE de `users`, `public_ride_listings`, `subscriptions` y `sos_events`. Los índices parciales limitan el impacto a las filas que cumplen el predicado. |
| Seguridad | Los índices parciales no alteran RLS: las políticas se evalúan después del acceso a filas. `rbs` sigue sin `BYPASSRLS`. |
| Rollback | `DROP INDEX IF EXISTS <nombre>` para cada uno; `DROP EXTENSION pg_trgm` solo si no hay otros usuarios. |

## 5. Verificación de planes después

| Consulta | Nodo usado (DESPUÉS) | Exec antes → después (ms) |
|---|---|---:|
| Q01 | `BitmapOr` de `idx_users_email_text_trgm` + `idx_users_display_name_trgm` | 13,30 → 0,57 |
| Q04 | `Index Scan using idx_prl_country_board_expr` | 4,64 → 0,08 |
| Q05 | `Index Scan using idx_sos_active_recent_coords` | 0,11 → 0,07 |
| Q07 | `Index Scan using idx_subscriptions_leader_user` | 0,59 → 0,07 |
| Q10 | `Index Scan using idx_subscriptions_revocations` | 0,39 → 0,01 |

Q03 sigue usando el índice **preexistente** `idx_public_ride_listings_country`; la diferencia observada en una corrida suelta era ruido de caché y ya está controlada en la tabla maestra.
