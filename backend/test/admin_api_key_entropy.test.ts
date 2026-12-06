import { describe, expect, it } from 'vitest';
import { validateProductionAdminKeyConfig } from '../src/lib/auth.js';

const STRONG_KEY_43 = 'X9mK2pQ7vL4nR8wT1zB6cF3hJ5yN0uA2dE8gS4kW7qM';
const OTHER_STRONG_SECRET = 'Q2wE4rT6yU8iO0pA2sD4fG6hJ8kL0zX2cV4bN6mK8jH';

describe('validateProductionAdminKeyConfig — entropía de ADMIN_API_KEY en producción (Deuda #2)', () => {
  it('T1: NODE_ENV=production sin ADMIN_API_KEY o solo whitespace lanza FATAL_ADMIN_KEY_CONFIG', () => {
    expect(() =>
      validateProductionAdminKeyConfig({ NODE_ENV: 'production' })
    ).toThrow(/FATAL_ADMIN_KEY_CONFIG/);

    expect(() =>
      validateProductionAdminKeyConfig({ NODE_ENV: 'production', ADMIN_API_KEY: '     ' })
    ).toThrow(/FATAL_ADMIN_KEY_CONFIG/);
  });

  it('T2: NODE_ENV=production con ADMIN_API_KEY de 10 chars lanza FATAL_ADMIN_KEY_CONFIG sin filtrar la clave', () => {
    const shortKey = 'Ab12Cd34Ef';
    let caught: Error | undefined;
    try {
      validateProductionAdminKeyConfig({ NODE_ENV: 'production', ADMIN_API_KEY: shortKey });
    } catch (err) {
      caught = err as Error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught?.message).toMatch(/FATAL_ADMIN_KEY_CONFIG/);
    expect(caught?.message).toMatch(/al menos 32 caracteres/);
    expect(caught?.message).not.toContain(shortKey);
    expect(caught?.message).not.toContain(shortKey.slice(0, 4));
  });

  it('T3: NODE_ENV=production rechaza placeholders exactos y substrings del repo sin filtrar la clave', () => {
    const forbiddenCases = [
      'changeme',
      'rbs-dev-admin-secret-key-2026-extra-padding',
      'test-admin-key-copied-to-render-2026-extra',
      'REEMPLAZA_ESTO_CON_UNA_CLAVE_SEGURA_DE_32_CHARS'
    ];
    for (const badKey of forbiddenCases) {
      let caught: Error | undefined;
      try {
        validateProductionAdminKeyConfig({ NODE_ENV: 'production', ADMIN_API_KEY: badKey });
      } catch (err) {
        caught = err as Error;
      }
      expect(caught, `${badKey} debe ser rechazada`).toBeInstanceOf(Error);
      expect(caught?.message).toMatch(/FATAL_ADMIN_KEY_CONFIG/);
      expect(caught?.message).toMatch(/placeholder prohibido/);
      expect(caught?.message).not.toContain(badKey);
      expect(caught?.message).not.toContain(badKey.slice(0, 4));
    }
  });

  it('T4: NODE_ENV=production con clave aleatoria de 43 chars base64url NO lanza', () => {
    expect(() =>
      validateProductionAdminKeyConfig({
        NODE_ENV: 'production',
        ADMIN_API_KEY: STRONG_KEY_43,
        AUTH_TOKEN_KEYS_JSON: JSON.stringify({ k1: OTHER_STRONG_SECRET })
      })
    ).not.toThrow();
  });

  it('T5: NODE_ENV=development con ADMIN_API_KEY débil NO lanza', () => {
    expect(() =>
      validateProductionAdminKeyConfig({
        NODE_ENV: 'development',
        ADMIN_API_KEY: 'dev'
      })
    ).not.toThrow();
  });

  it('T6: VITEST activo con NODE_ENV=production y ADMIN_API_KEY débil NO lanza', () => {
    expect(() =>
      validateProductionAdminKeyConfig({
        NODE_ENV: 'production',
        VITEST: 'true',
        ADMIN_API_KEY: 'test-admin-key-cors-2026'
      })
    ).not.toThrow();
  });

  it('T7a: NODE_ENV=production con ADMIN_API_KEY igual a un secreto de AUTH_TOKEN_KEYS_JSON lanza FATAL_ADMIN_KEY_CONFIG', () => {
    let caught: Error | undefined;
    try {
      validateProductionAdminKeyConfig({
        NODE_ENV: 'production',
        ADMIN_API_KEY: STRONG_KEY_43,
        AUTH_TOKEN_KEYS_JSON: JSON.stringify({ k1: STRONG_KEY_43 })
      });
    } catch (err) {
      caught = err as Error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught?.message).toMatch(/FATAL_ADMIN_KEY_CONFIG/);
    expect(caught?.message).not.toContain(STRONG_KEY_43);
  });

  it('T7b: AUTH_TOKEN_KEYS_JSON malformado en llamada directa NO lanza SyntaxError (retorna sin lanzar si ADMIN_API_KEY es fuerte)', () => {
    expect(() =>
      validateProductionAdminKeyConfig({
        NODE_ENV: 'production',
        ADMIN_API_KEY: STRONG_KEY_43,
        AUTH_TOKEN_KEYS_JSON: '{invalid-json'
      })
    ).not.toThrow();
  });

  it('T7c: AUTH_TOKEN_KEYS_JSON válido pero no-objeto ("[]" o "\\"string\\"") con ADMIN_API_KEY fuerte NO lanza', () => {
    expect(() =>
      validateProductionAdminKeyConfig({
        NODE_ENV: 'production',
        ADMIN_API_KEY: STRONG_KEY_43,
        AUTH_TOKEN_KEYS_JSON: '[]'
      })
    ).not.toThrow();

    expect(() =>
      validateProductionAdminKeyConfig({
        NODE_ENV: 'production',
        ADMIN_API_KEY: STRONG_KEY_43,
        AUTH_TOKEN_KEYS_JSON: '"string"'
      })
    ).not.toThrow();
  });
});
