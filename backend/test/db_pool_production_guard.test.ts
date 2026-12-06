import { afterEach, describe, expect, it } from 'vitest';
import {
  assertProductionConnectionStringSafe,
  createPgPool,
  resolveDefaultConnectionString
} from '../src/db/pool.js';

const RENDER_VALID_URL =
  'postgresql://rbs_prod:Str0ngP4ss_2026!@dpg-abc123def456-a.oregon-postgres.render.com/rbs';

describe('pool.ts — guard fail-closed de producción (FATAL_DB_CONFIG)', () => {
  describe('Bloque A — resolveDefaultConnectionString', () => {
    it('T1: NODE_ENV=production sin DATABASE_URL lanza FATAL_DB_CONFIG (sin leer .env/.env.example)', () => {
      expect(() =>
        resolveDefaultConnectionString({
          NODE_ENV: 'production'
        })
      ).toThrow(/FATAL_DB_CONFIG/);
    });

    it('T2: NODE_ENV=production con PG_TEST_URL pero sin DATABASE_URL lanza FATAL_DB_CONFIG (ignora PG_TEST_URL)', () => {
      expect(() =>
        resolveDefaultConnectionString({
          NODE_ENV: 'production',
          PG_TEST_URL: RENDER_VALID_URL
        })
      ).toThrow(/FATAL_DB_CONFIG/);
    });

    it('T6a: NODE_ENV=production con URL válida de Render devuelve la URL', () => {
      const resolved = resolveDefaultConnectionString({
        NODE_ENV: 'production',
        DATABASE_URL: RENDER_VALID_URL
      });
      expect(resolved).toBe(RENDER_VALID_URL);
    });
  });

  describe('Bloque B — assertProductionConnectionStringSafe', () => {
    it('T3: rechaza rbs_dev_password en minúsculas y mayúsculas (case-insensitive)', () => {
      expect(() =>
        assertProductionConnectionStringSafe(
          'postgresql://rbs:rbs_dev_password@dpg-abc123-a.oregon-postgres.render.com/rbs'
        )
      ).toThrow(/FATAL_DB_CONFIG/);

      expect(() =>
        assertProductionConnectionStringSafe(
          'postgresql://rbs:RBS_DEV_PASSWORD@dpg-abc123-a.oregon-postgres.render.com/rbs'
        )
      ).toThrow(/FATAL_DB_CONFIG/);
    });

    it('T4: rechaza hosts locales prohibidos (localhost, 127.0.0.1, [::1], 0.0.0.0, host.docker.internal)', () => {
      const forbiddenHosts = [
        'localhost',
        '127.0.0.1',
        '[::1]',
        '0.0.0.0',
        'host.docker.internal'
      ];
      for (const host of forbiddenHosts) {
        expect(
          () => assertProductionConnectionStringSafe(`postgresql://rbs_prod:Str0ngP4ss!@${host}:5432/rbs`),
          `host ${host} debe ser rechazado`
        ).toThrow(/FATAL_DB_CONFIG/);
      }
    });

    it('T5 (C6): rechaza URL malformada (incl. password con @ sin encodear) y protocolo no-Postgres con FATAL_DB_CONFIG', () => {
      const malformedUrls = [
        'not-a-valid-url',
        'postgres://user:p@ss@dpg-abc123-a.oregon-postgres.render.com/rbs',
        'postgres://user:pass@:badport/rbs'
      ];
      for (const url of malformedUrls) {
        let caught: unknown;
        try {
          assertProductionConnectionStringSafe(url);
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(Error);
        expect(caught).not.toBeInstanceOf(TypeError);
        expect((caught as Error).message).toMatch(/FATAL_DB_CONFIG.*malformada/i);
      }

      expect(() =>
        assertProductionConnectionStringSafe('http://dpg-abc123-a.oregon-postgres.render.com/rbs')
      ).toThrow(/FATAL_DB_CONFIG/);
    });

    it('T6b: acepta URL válida de Render sin lanzar', () => {
      expect(() => assertProductionConnectionStringSafe(RENDER_VALID_URL)).not.toThrow();
    });
  });

  describe('Bloque C — createPgPool', () => {
    const savedNodeEnv = process.env.NODE_ENV;
    const savedVitest = process.env.VITEST;

    afterEach(() => {
      if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = savedNodeEnv;

      if (savedVitest === undefined) delete process.env.VITEST;
      else process.env.VITEST = savedVitest;
    });

    it('T7: valida connectionString explícito cuando NODE_ENV=production y !VITEST, y no bloquea en VITEST', async () => {
      process.env.NODE_ENV = 'production';
      delete process.env.VITEST;

      expect(() =>
        createPgPool('postgresql://rbs_prod:Str0ngP4ss!@localhost:5433/rbs')
      ).toThrow(/FATAL_DB_CONFIG/);

      expect(() =>
        createPgPool('postgresql://rbs_prod:rbs_dev_password@dpg-abc123-a.oregon-postgres.render.com/rbs')
      ).toThrow(/FATAL_DB_CONFIG/);

      // Bajo VITEST, una URL de test local con rbs_test sigue permitida
      process.env.VITEST = 'true';
      const testPool = createPgPool('postgres://rbs:rbs_dev_password@localhost:5433/rbs_test');
      await testPool.end();
    });
  });

  describe('Bloque D — encoding (C8 y C9)', () => {
    it('C8: detecta rbs_dev_password camuflada con percent-encoding (%72bs_dev_password y rama catch con % inválido)', () => {
      expect(() =>
        assertProductionConnectionStringSafe(
          'postgres://user:%72bs_dev_password@dpg-abc123-a.oregon-postgres.render.com/rbs'
        )
      ).toThrow(/FATAL_DB_CONFIG/);

      expect(() =>
        assertProductionConnectionStringSafe(
          'postgres://user:%52%42%53_dev_password@dpg-abc123-a.oregon-postgres.render.com/rbs'
        )
      ).toThrow(/FATAL_DB_CONFIG/);

      // Fuerza URIError en decodeURIComponent (%ZZ inválido) para ejercitar el fallback del catch
      expect(() =>
        assertProductionConnectionStringSafe(
          'postgres://user:pre%ZZ%72bs_dev_password@dpg-abc123-a.oregon-postgres.render.com/rbs'
        )
      ).toThrow(/FATAL_DB_CONFIG/);
    });

    it('C9: acepta password con @ correctamente encodeado como %40 en URL válida de Render', () => {
      expect(() =>
        assertProductionConnectionStringSafe(
          'postgres://user:p%40ss@dpg-abc123-a.oregon-postgres.render.com/rbs'
        )
      ).not.toThrow();
    });
  });
});
