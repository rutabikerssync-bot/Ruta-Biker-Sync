-- =============================================================================
-- Ruta Biker Sync — Migración 0033_hot_indexes_and_fixes.sql
-- 1. Corrige triggers de jerarquía/directiva en `groups` (0002 / 0004):
--    - `memberships` usa `club_role` (no `role`) y la comparación es case-insensitive.
-- 2. Crea índices compuestos faltantes sobre las consultas calientes del backend.
-- =============================================================================

BEGIN;

-- 1. Corrección de trigger trg_groups_hierarchy_transition_fn (0004 usaba `role` inexistente)
CREATE OR REPLACE FUNCTION trg_groups_hierarchy_transition_fn()
RETURNS TRIGGER AS $$
DECLARE
    v_sponsor_tier TEXT;
    v_officer_count INT;
    v_age_days INT;
BEGIN
    IF OLD.tier IS NOT NULL AND NEW.tier = OLD.tier THEN
        RETURN NEW;
    END IF;

    v_age_days := EXTRACT(DAY FROM (now() - NEW.created_at))::INT;

    IF NEW.tier = 'MG' THEN
        IF v_age_days < 90 THEN
            RAISE EXCEPTION 'RULES R3.4: La transición a Moto Group (MG) requiere al menos 90 días de antigüedad como RC (actual: % días)', v_age_days;
        END IF;
    ELSIF NEW.tier = 'GANG' THEN
        IF v_age_days < 180 THEN
            RAISE EXCEPTION 'RULES R3.4: La transición a GANG requiere al menos 180 días de antigüedad (actual: % días)', v_age_days;
        END IF;

        -- Verificar cargos de Mesa Directiva usando club_role (case-insensitive y slugs canónicos)
        SELECT COUNT(DISTINCT role_key) INTO v_officer_count
        FROM (
            SELECT CASE lower(club_role)
                     WHEN 'presidente' THEN 'presidente'
                     WHEN 'vice' THEN 'vice'
                     WHEN 'vicepresidente' THEN 'vice'
                     WHEN 'sargento_armas' THEN 'sargento_armas'
                     WHEN 'sargento de armas' THEN 'sargento_armas'
                   END AS role_key
            FROM memberships
            WHERE group_id = NEW.id
              AND invite_state = 'accepted'
              AND lower(club_role) IN ('presidente', 'vice', 'vicepresidente', 'sargento_armas', 'sargento de armas')
            UNION
            SELECT CASE lower(club_role)
                     WHEN 'presidente' THEN 'presidente'
                     WHEN 'vice' THEN 'vice'
                     WHEN 'vicepresidente' THEN 'vice'
                     WHEN 'sargento_armas' THEN 'sargento_armas'
                     WHEN 'sargento de armas' THEN 'sargento de armas'
                   END AS role_key
            FROM group_leaders
            WHERE group_id = NEW.id
              AND lower(club_role) IN ('presidente', 'vice', 'vicepresidente', 'sargento_armas', 'sargento de armas')
        ) officers
        WHERE role_key IS NOT NULL;

        IF v_officer_count < 3 THEN
            RAISE EXCEPTION 'RULES R3.4: La transición a GANG requiere contar con Presidente, Vicepresidente y Sargento de Armas activos en la directiva';
        END IF;
    ELSIF NEW.tier = 'MC' THEN
        IF v_age_days < 365 THEN
            RAISE EXCEPTION 'RULES R3.4: La transición a Motorcycle Club (MC) tradicional requiere al menos 365 días de antigüedad (actual: % días)', v_age_days;
        END IF;

        IF NEW.sponsor_group_id IS NULL THEN
            RAISE EXCEPTION 'RULES R3.4: Un club no puede graduarse a MC sin un club padrino formal (sponsor_group_id)';
        END IF;

        SELECT tier INTO v_sponsor_tier
        FROM groups
        WHERE id = NEW.sponsor_group_id;

        IF v_sponsor_tier IS DISTINCT FROM 'MC' THEN
            RAISE EXCEPTION 'RULES R3.4: El club padrino debe ostentar rango MC confirmado';
        END IF;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 2. Corrección de trigger trg_groups_minimum_directiva_on_activate_fn (case-insensitive y slugs canónicos)
CREATE OR REPLACE FUNCTION trg_groups_minimum_directiva_on_activate_fn()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.status = 'active' AND OLD.status != 'active' THEN
        IF NOT EXISTS (
            SELECT 1 FROM group_leaders
            WHERE group_id = NEW.id
              AND lower(club_role) IN ('presidente', 'vice', 'vicepresidente', 'sargento_armas', 'sargento de armas')
        ) THEN
            RAISE EXCEPTION 'D46: El grupo % no puede activarse sin directiva mínima (Presidente, Vicepresidente, Sargento de Armas)', NEW.id;
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 3. Índices compuestos calientes para ACL, SOS, auditoría, consentimientos y votaciones
CREATE INDEX IF NOT EXISTS idx_memberships_user_invite_state
    ON memberships (user_id, invite_state);

CREATE INDEX IF NOT EXISTS idx_group_leaders_user_id
    ON group_leaders (user_id);

CREATE INDEX IF NOT EXISTS idx_badges_receiver_created_at
    ON badges (receiver, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ride_participants_user_counted
    ON ride_participants (user_id, counted_for_rank);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_action_target_created
    ON admin_audit_logs (action, target_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_target
    ON admin_audit_logs (target_type, target_id);

CREATE INDEX IF NOT EXISTS idx_consents_user_kind_created
    ON consents (user_id, kind, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ephemeral_telemetry_ride_user_recorded
    ON ephemeral_telemetry (ride_id, user_id, recorded_at DESC);

CREATE INDEX IF NOT EXISTS idx_ephemeral_telemetry_recorded_coords
    ON ephemeral_telemetry (recorded_at DESC, lat, lng);

CREATE INDEX IF NOT EXISTS idx_vault_recovery_attempts_user_created
    ON vault_recovery_attempts (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_invitations_invited_user_state_created
    ON invitations (invited_user, state, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_moderation_reports_state_created
    ON moderation_reports (state, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_rides_host_group_starts
    ON rides (host_group, starts_at DESC);

CREATE INDEX IF NOT EXISTS idx_leader_vote_ballots_vote_leader
    ON leader_vote_ballots (vote_id, leader);

CREATE INDEX IF NOT EXISTS idx_fcm_tokens_user_id
    ON fcm_tokens (user_id);

COMMIT;
