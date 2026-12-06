import { X509Certificate } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { resolveProductionPoolSslConfig } from '../src/db/pool.js';

const PROD_ENV: NodeJS.ProcessEnv = { NODE_ENV: 'production' };

// Certificado X.509 autofirmado efímero solo para pruebas unitarias (CN=rbs-test-ca; NO es el CA de Neon).
const TEST_SELF_SIGNED_CA_PEM = [
  '-----BEGIN CERTIFICATE-----',
  'MIIBYTCCAQagAwIBAgIUPRXPYoHBQ1vazSAsBhudVPH0u3gwCgYIKoZIzj0EAwIw',
  'FjEUMBIGA1UEAwwLcmJzLXRlc3QtY2EwHhcNMjYxMjA2MTc0NTM1WhcNMjYxMjA3',
  'MTc0NTM1WjAWMRQwEgYDVQQDDAtyYnMtdGVzdC1jYTBZMBMGByqGSM49AgEGCCqG',
  'SM49AwEHA0IABAvbaduG1HId7XZTmkh+hBFCS4N7KC4EtmiFmHRn0YtFa3m1BaQA',
  '0A6jQwBDWBc2pFfdymLl+mMwVFAiNy2pUVajMjAwMB0GA1UdDgQWBBSB53B4U6am',
  'IY5bdct0w18wcApwDjAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0kAMEYC',
  'IQCittsvthbwX6oFnKFmJ7VyIpAhKu/wP3V2uojWMNxvPgIhANjfFfSRAdIFUqxR',
  'x4i/yvZD6Oleneeaq80v9IdyVNUi',
  '-----END CERTIFICATE-----'
].join('\n');

describe('resolveProductionPoolSslConfig — SSL explícito en pg.Pool (#4)', () => {
  it('T1: producción con ?sslmode=require → { rejectUnauthorized: true }', () => {
    const ssl = resolveProductionPoolSslConfig(
      'postgresql://user:secret@ep-example.us-east-1.aws.neon.tech/neondb?sslmode=require',
      PROD_ENV
    );
    expect(ssl).toEqual({ rejectUnauthorized: true });
  });

  it('T2: producción con ?sslmode=verify-full → { rejectUnauthorized: true }', () => {
    const ssl = resolveProductionPoolSslConfig(
      'postgresql://user:secret@ep-example.us-east-1.aws.neon.tech/neondb?sslmode=verify-full',
      PROD_ENV
    );
    expect(ssl).toEqual({ rejectUnauthorized: true });
  });

  it('T3: producción sin sslmode en URL → { rejectUnauthorized: true } (fuerza TLS verificado)', () => {
    const ssl = resolveProductionPoolSslConfig(
      'postgresql://user:secret@ep-example.us-east-1.aws.neon.tech/neondb',
      PROD_ENV
    );
    expect(ssl).toEqual({ rejectUnauthorized: true });
  });

  it('T4: producción con sslmode=disable / allow / no-verify → lanza FATAL_DB_CONFIG', () => {
    for (const mode of ['disable', 'allow', 'no-verify', 'DISABLE']) {
      expect(() =>
        resolveProductionPoolSslConfig(
          `postgresql://user:secret@ep-example.us-east-1.aws.neon.tech/neondb?sslmode=${mode}`,
          PROD_ENV
        )
      ).toThrow(/FATAL_DB_CONFIG/);
    }
  });

  it('T5: producción con DB_SSL_CA_CERT (\\n escapados) → convierte a PEM multilínea válido con rejectUnauthorized: true', () => {
    const escapedPem = TEST_SELF_SIGNED_CA_PEM.replace(/\n/g, '\\n');
    const ssl = resolveProductionPoolSslConfig(
      'postgresql://user:secret@ep-example.us-east-1.aws.neon.tech/neondb?sslmode=require',
      { ...PROD_ENV, DB_SSL_CA_CERT: escapedPem }
    );
    expect(ssl).toEqual({ rejectUnauthorized: true, ca: TEST_SELF_SIGNED_CA_PEM });
    const caStr = (ssl as { ca: string }).ca;
    expect(caStr).toContain('-----BEGIN CERTIFICATE-----');
    expect(caStr).toContain('-----END CERTIFICATE-----');
    expect(caStr).not.toContain('\\n');
    const parsedCert = new X509Certificate(caStr);
    expect(parsedCert.subject).toContain('CN=rbs-test-ca');
  });

  it('T6: VITEST=true o NODE_ENV=development → undefined (sin forzar TLS)', () => {
    expect(
      resolveProductionPoolSslConfig(
        'postgres://rbs:rbs_dev_password@localhost:5433/rbs_test',
        { NODE_ENV: 'production', VITEST: 'true' }
      )
    ).toBeUndefined();

    expect(
      resolveProductionPoolSslConfig(
        'postgres://rbs:rbs_dev_password@localhost:5433/rbs',
        { NODE_ENV: 'development' }
      )
    ).toBeUndefined();
  });

  it('T7: robustez frente a pg@9 (uselibpqcompat=true&sslmode=require) → mantiene { rejectUnauthorized: true } explícito', () => {
    const ssl = resolveProductionPoolSslConfig(
      'postgresql://user:secret@ep-example.us-east-1.aws.neon.tech/neondb?uselibpqcompat=true&sslmode=require',
      PROD_ENV
    );
    expect(ssl).toEqual({ rejectUnauthorized: true });
  });
});
