CREATE TABLE IF NOT EXISTS ride_telemetry_events (
  event_id TEXT PRIMARY KEY,
  ride_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  value BIGINT NOT NULL DEFAULT 0,
  xp_awarded INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ride_telemetry_events_user_ride
  ON ride_telemetry_events (user_id, ride_id, created_at DESC);
