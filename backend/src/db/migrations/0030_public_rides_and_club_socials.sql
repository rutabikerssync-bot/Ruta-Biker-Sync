-- 0030_public_rides_and_club_socials.sql
-- Rodadas Abiertas MVP 1 + MVP 2.
-- rbs es owner no-super/no-bypassrls y club_routes tiene FORCE ROW LEVEL SECURITY:
-- la cartelera pública NUNCA lee club_routes directamente. La proyección segura vive en
-- public_ride_listings (sin RLS) y solo contiene datos públicos: club, capitán (alias),
-- recorrido, paradas y redes del club. Sin GPS en vivo, teléfonos ni correos.
-- No incluir BEGIN/COMMIT: node-pg-migrate ya envuelve cada migración en transacción.

ALTER TABLE groups
  ADD COLUMN IF NOT EXISTS facebook_url TEXT NULL,
  ADD COLUMN IF NOT EXISTS instagram_url TEXT NULL,
  ADD COLUMN IF NOT EXISTS whatsapp_group_url TEXT NULL;

ALTER TABLE club_routes
  ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS public_slug TEXT NULL,
  ADD COLUMN IF NOT EXISTS difficulty TEXT NULL,
  ADD COLUMN IF NOT EXISTS max_participants INT NULL,
  ADD COLUMN IF NOT EXISTS requirements TEXT NULL,
  ADD COLUMN IF NOT EXISTS meeting_point_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS destination_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS estimated_distance_km NUMERIC(8,2) NULL,
  ADD COLUMN IF NOT EXISTS estimated_duration_min INT NULL,
  ADD COLUMN IF NOT EXISTS route_geojson JSONB NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_club_routes_public_slug
  ON club_routes (public_slug) WHERE public_slug IS NOT NULL;

CREATE TABLE IF NOT EXISTS public_ride_listings (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  route_id                 UUID NOT NULL UNIQUE REFERENCES club_routes(id) ON DELETE CASCADE,
  slug                     TEXT NOT NULL UNIQUE,
  club_id                  UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  club_name                TEXT NOT NULL,
  club_logo_url            TEXT NULL,
  club_facebook_url        TEXT NULL,
  club_instagram_url       TEXT NULL,
  club_whatsapp_group_url  TEXT NULL,
  captain_alias            TEXT NOT NULL,
  title                    TEXT NOT NULL,
  description              TEXT NULL,
  starts_at                TIMESTAMPTZ NULL,
  ends_at                  TIMESTAMPTZ NULL,
  status                   TEXT NOT NULL,
  is_public                BOOLEAN NOT NULL DEFAULT true,
  difficulty               TEXT NULL,
  max_participants         INT NULL,
  requirements             TEXT NULL,
  meeting_point_name       TEXT NULL,
  destination_name         TEXT NULL,
  estimated_distance_km    NUMERIC(8,2) NULL,
  estimated_duration_min   INT NULL,
  route_geojson            JSONB NULL,
  stops_json               JSONB NOT NULL DEFAULT '[]'::jsonb,
  confirmed_participants   JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_public_ride_listings_board
  ON public_ride_listings (is_public, status, starts_at);

CREATE TABLE IF NOT EXISTS public_ride_join_requests (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  route_id        UUID NOT NULL REFERENCES club_routes(id) ON DELETE CASCADE,
  rider_name      TEXT NOT NULL,
  bike_model      TEXT NULL,
  contact_channel TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','approved','rejected')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_by     UUID NULL REFERENCES users(id),
  reviewed_at     TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_public_ride_join_requests_route_status
  ON public_ride_join_requests (route_id, status, created_at DESC);
