import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readInitMigrationSql } from '../src/db/pool.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationDir = path.resolve(here, '../src/db/migrations');

function migrationSql(file: string): string {
  return fs.readFileSync(path.join(migrationDir, file), 'utf8').trim();
}

describe('Registro de migraciones de arranque', () => {
  it('incluye 0015, 0016 y 0017 después de 0014', () => {
    const sql = readInitMigrationSql();
    const markers = [
      migrationSql('0014_profile_enrichment.sql'),
      migrationSql('0015_add_mf_tier.sql'),
      migrationSql('0016_club_profile.sql'),
      migrationSql('0017_club_routes_and_profile_version.sql')
    ];

    for (const marker of markers) {
      expect(sql).toContain(marker);
    }

    const positions = markers.map((marker) => sql.indexOf(marker));
    expect(positions[0]).toBeGreaterThanOrEqual(0);
    expect(positions[0]).toBeLessThan(positions[1]);
    expect(positions[1]).toBeLessThan(positions[2]);
    expect(positions[2]).toBeLessThan(positions[3]);
  });

  it('registra 0019 para permitir invitaciones abiertas compartidas por QR', () => {
    const sql = readInitMigrationSql();
    expect(sql).toContain(migrationSql('0019_open_qr_invitations.sql'));
    expect(sql).toContain('ALTER COLUMN invited_user DROP NOT NULL');
  });

  it('registra 0022 para persistir la clave pública SOS publicada por el móvil', () => {
    const sql = readInitMigrationSql();
    expect(sql).toContain(migrationSql('0022_sos_public_keys.sql'));
    expect(sql).toContain('sos_public_key BYTEA');
  });

  it('registra 0023 para ACL, rate limit e idempotencia de notificaciones', () => {
    const sql = readInitMigrationSql();
    expect(sql).toContain(migrationSql('0023_notification_send_guard.sql'));
    expect(sql).toContain('notification_send_receipts');
    expect(sql).toContain('PRIMARY KEY (sender_user_id, message_id)');
  });

  it('registra 0030 para rodadas abiertas sin filtrar datos privados', () => {
    const sql = readInitMigrationSql();
    expect(sql).toContain(migrationSql('0030_public_rides_and_club_socials.sql'));
    expect(sql).toContain('public_ride_listings');
    expect(sql).toContain('public_ride_join_requests');
    expect(sql).not.toMatch(/CREATE TABLE IF NOT EXISTS public_ride_listings[\s\S]*manifest_ride_secret_key_hex/);
  });

  it('registra 0031 para filtro por pais en public_ride_listings', () => {
    const sql = readInitMigrationSql();
    expect(sql).toContain(migrationSql('0031_public_rides_country.sql'));
    expect(sql).toContain('idx_public_ride_listings_country');
  });

  it('registra 0032 con los indices de optimizacion', () => {
    const sql = readInitMigrationSql();
    const marker = migrationSql('0032_query_indexes.sql');
    expect(sql).toContain(marker);
    expect(sql.indexOf(marker)).toBeGreaterThan(sql.indexOf(migrationSql('0031_public_rides_country.sql')));
    expect(sql).toContain('idx_users_email_text_trgm');
    expect(sql).toContain('idx_prl_country_board_expr');
    expect(sql).toContain('idx_subscriptions_revocations');
  });

  it('registra 0033 (indices compuestos y fixes de triggers) y 0034 (telemetria piloto)', () => {
    const sql = readInitMigrationSql();
    const m33 = migrationSql('0033_hot_indexes_and_fixes.sql');
    const m34 = migrationSql('0034_pilot_telemetry.sql');
    expect(sql).toContain(m33);
    expect(sql).toContain(m34);
    expect(sql.indexOf(m33)).toBeGreaterThan(sql.indexOf(migrationSql('0032_query_indexes.sql')));
    expect(sql.indexOf(m34)).toBeGreaterThan(sql.indexOf(m33));
    expect(sql).toContain('idx_memberships_user_invite_state');
    expect(sql).toContain('idx_consents_user_kind_created');
    expect(sql).toContain('pilot_devices');
    expect(sql).toContain('pilot_device_events');
  });
});
