-- =============================================================================
-- Ruta Biker Sync — Migración 0032_query_indexes.sql
-- Optimización basada en EXPLAIN ANALYZE (docs/optimization/).
-- NO modifica columnas ni tablas. Solo crea una extensión e índices.
-- Requiere que backend/src/lib/admin.ts use email::text en la búsqueda ILIKE.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Q01: búsqueda de usuarios en admin. email es CITEXT; el opclass trgm
-- no aplica sobre citext, por eso el índice es sobre la expresión ::text.
-- Medido: Seq Scan 14,60 ms -> BitmapOr 0,45 ms (media de 12 ejecuciones).
CREATE INDEX IF NOT EXISTS idx_users_email_text_trgm
  ON users USING gin ((email::text) gin_trgm_ops);

-- Q01: second branch of the OR in the admin user search.
CREATE INDEX IF NOT EXISTS idx_users_display_name_trgm
  ON users USING gin (display_name gin_trgm_ops);

-- Q04: /rodadas filtra con upper(trim(country_code)); el índice existente
-- idx_public_ride_listings_country (country_code directo) no es usable.
-- Medido: Seq Scan 5,14 ms -> Index Scan 0,15 ms.
CREATE INDEX IF NOT EXISTS idx_prl_country_board_expr
  ON public_ride_listings
  USING btree (upper(trim(country_code)), starts_at ASC NULLS LAST, created_at DESC)
  WHERE is_public = true AND status NOT IN ('cancelled', 'completed');

-- Q07: LEFT JOIN de líderes con suscripciones tipo leader.
-- Medido: Seq Scan 0,48 ms -> Index Scan 0,05 ms.
CREATE INDEX IF NOT EXISTS idx_subscriptions_leader_user
  ON subscriptions (user_id) WHERE kind = 'leader';

-- Q05: /v1/sos/nearby (bounding box + estado activo).
-- Medido: BitmapAnd de 2 índices 0,12 ms -> Index Scan 0,08 ms.
CREATE INDEX IF NOT EXISTS idx_sos_active_recent_coords
  ON sos_events (latitude, longitude, created_at) WHERE status = 'active';

-- Q10: /v1/revocations (estado + grupo opcional).
-- Medido: Seq Scan 0,45 ms -> Index Scan <0,01 ms.
CREATE INDEX IF NOT EXISTS idx_subscriptions_revocations
  ON subscriptions (assigned_group_id, user_id)
  WHERE state IN ('refunded', 'on_hold', 'expired');
