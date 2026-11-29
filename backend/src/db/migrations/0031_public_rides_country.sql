-- 0031_public_rides_country.sql
-- Agrega country_code a public_ride_listings para filtrar rodadas abiertas por país.
-- No incluir BEGIN/COMMIT: node-pg-migrate ya envuelve cada migración en transacción.

ALTER TABLE public_ride_listings
  ADD COLUMN IF NOT EXISTS country_code CHAR(2) NULL;

UPDATE public_ride_listings l
   SET country_code = g.country_code
  FROM groups g
 WHERE l.club_id = g.id
   AND l.country_code IS NULL;

CREATE INDEX IF NOT EXISTS idx_public_ride_listings_country
  ON public_ride_listings (is_public, country_code, status, starts_at);
