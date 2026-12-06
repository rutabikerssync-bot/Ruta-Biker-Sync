import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { DbExecutor } from '../src/db/pool.js';

function createStubDb(): DbExecutor {
  return {
    async query() {
      return { rows: [], command: '', rowCount: 0, oid: 0, fields: [] };
    },
    async end() {}
  };
}

function createProdEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    NODE_ENV: 'production',
    TRUST_PROXY: '1',
    AUTH_TOKEN_ACTIVE_KID: 'k1',
    AUTH_TOKEN_KEYS_JSON: JSON.stringify({ k1: 'a'.repeat(64) }),
    ...extra
  };
}

describe('Rate limit global configurable y exenciones (Commit 4)', () => {
  it('Test 1: limita tras RATE_LIMIT_GLOBAL_MAX peticiones devolviendo 429', async () => {
    const app = await buildApp({
      db: createStubDb(),
      env: { ...process.env, NODE_ENV: 'test', RATE_LIMIT_GLOBAL_MAX: '3' }
    });
    await app.ready();
    try {
      for (let i = 0; i < 3; i++) {
        const res = await app.inject({ method: 'GET', url: '/' });
        expect(res.statusCode).toBe(200);
      }
      const blocked = await app.inject({ method: 'GET', url: '/' });
      expect(blocked.statusCode).toBe(429);
    } finally {
      await app.close();
    }
  });

  it('Test 2: /health, /readyz y /v1/play/rtdn están exentas del rate limit global', async () => {
    const app = await buildApp({
      db: createStubDb(),
      env: { ...process.env, NODE_ENV: 'test', RATE_LIMIT_GLOBAL_MAX: '2' }
    });
    await app.ready();
    try {
      for (let i = 0; i < 5; i++) {
        const healthRes = await app.inject({ method: 'GET', url: '/health' });
        expect(healthRes.statusCode).toBe(200);

        const readyRes = await app.inject({ method: 'GET', url: '/readyz' });
        expect(readyRes.statusCode).toBe(200);

        const rtdnRes = await app.inject({ method: 'POST', url: '/v1/play/rtdn', payload: {} });
        expect(rtdnRes.statusCode).not.toBe(429);
      }
    } finally {
      await app.close();
    }
  });

  it('Test 3: con TRUST_PROXY=1, IPs distintas en x-forwarded-for tienen buckets separados', async () => {
    const app = await buildApp({
      db: createStubDb(),
      env: { ...process.env, NODE_ENV: 'test', TRUST_PROXY: '1', RATE_LIMIT_GLOBAL_MAX: '2' }
    });
    await app.ready();
    try {
      for (let i = 0; i < 2; i++) {
        const r = await app.inject({
          method: 'GET',
          url: '/',
          headers: { 'x-forwarded-for': '203.0.113.10' }
        });
        expect(r.statusCode).toBe(200);
      }
      const blockedA = await app.inject({
        method: 'GET',
        url: '/',
        headers: { 'x-forwarded-for': '203.0.113.10' }
      });
      expect(blockedA.statusCode).toBe(429);

      const okB = await app.inject({
        method: 'GET',
        url: '/',
        headers: { 'x-forwarded-for': '203.0.113.20' }
      });
      expect(okB.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('Test 13: con TRUST_PROXY=1 y X-Forwarded-For: <ip-falsa>, <ip-real>, el rate limit usa <ip-real> y bloquea spoofing', async () => {
    const app = await buildApp({
      db: createStubDb(),
      env: { ...process.env, NODE_ENV: 'test', TRUST_PROXY: '1', RATE_LIMIT_GLOBAL_MAX: '2' }
    });
    await app.ready();
    try {
      const r1 = await app.inject({
        method: 'GET',
        url: '/',
        headers: { 'x-forwarded-for': '198.51.100.1, 203.0.113.50' }
      });
      expect(r1.statusCode).toBe(200);

      const r2 = await app.inject({
        method: 'GET',
        url: '/',
        headers: { 'x-forwarded-for': '198.51.100.2, 203.0.113.50' }
      });
      expect(r2.statusCode).toBe(200);

      // Aunque el atacante rote la IP falsa al principio, el último hop confiable sigue siendo 203.0.113.50 -> 429
      const blocked = await app.inject({
        method: 'GET',
        url: '/',
        headers: { 'x-forwarded-for': '198.51.100.3, 203.0.113.50' }
      });
      expect(blocked.statusCode).toBe(429);
    } finally {
      await app.close();
    }
  });
});

describe('Redirección HTTPS 307 en producción (Commit 4)', () => {
  it('Test 4: con NODE_ENV=production y x-forwarded-proto: http redirige con 307 a https://<host><url>', async () => {
    const app = await buildApp({
      db: createStubDb(),
      env: createProdEnv()
    });
    await app.ready();
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/?ref=check',
        headers: {
          host: 'ruta-biker-sync.onrender.com',
          'x-forwarded-proto': 'http'
        }
      });
      expect(res.statusCode).toBe(307);
      expect(res.headers.location).toBe('https://ruta-biker-sync.onrender.com/?ref=check');

      const postRes = await app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        headers: {
          host: 'ruta-biker-sync.onrender.com',
          'x-forwarded-proto': 'http, https'
        },
        payload: {}
      });
      expect(postRes.statusCode).toBe(307);
      expect(postRes.headers.location).toBe('https://ruta-biker-sync.onrender.com/v1/auth/login');
    } finally {
      await app.close();
    }
  });

  it('Test 5: con NODE_ENV=production y x-forwarded-proto: https no redirige (evita loop)', async () => {
    const app = await buildApp({
      db: createStubDb(),
      env: createProdEnv()
    });
    await app.ready();
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/',
        headers: {
          host: 'ruta-biker-sync.onrender.com',
          'x-forwarded-proto': 'https'
        }
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers.location).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('Test 6: /health, /readyz y /v1/play/rtdn no redirigen aunque llegue x-forwarded-proto: http', async () => {
    const app = await buildApp({
      db: createStubDb(),
      env: createProdEnv()
    });
    await app.ready();
    try {
      const healthRes = await app.inject({
        method: 'GET',
        url: '/health',
        headers: { host: 'ruta-biker-sync.onrender.com', 'x-forwarded-proto': 'http' }
      });
      expect(healthRes.statusCode).toBe(200);

      const readyRes = await app.inject({
        method: 'GET',
        url: '/readyz',
        headers: { host: 'ruta-biker-sync.onrender.com', 'x-forwarded-proto': 'http' }
      });
      expect(readyRes.statusCode).toBe(200);

      const rtdnRes = await app.inject({
        method: 'POST',
        url: '/v1/play/rtdn',
        headers: { host: 'ruta-biker-sync.onrender.com', 'x-forwarded-proto': 'http' },
        payload: {}
      });
      expect(rtdnRes.statusCode).not.toBe(307);
      expect(rtdnRes.headers.location).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('Test 7: fuera de producción (NODE_ENV=test) no redirige aunque llegue x-forwarded-proto: http', async () => {
    const app = await buildApp({
      db: createStubDb(),
      env: { ...process.env, NODE_ENV: 'test' }
    });
    await app.ready();
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/',
        headers: { host: '127.0.0.1:3000', 'x-forwarded-proto': 'http' }
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers.location).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('Test 8: OPTIONS (preflight CORS) con x-forwarded-proto: http en producción no redirige', async () => {
    const app = await buildApp({
      db: createStubDb(),
      env: createProdEnv()
    });
    await app.ready();
    try {
      const res = await app.inject({
        method: 'OPTIONS',
        url: '/v1/auth/login',
        headers: {
          host: 'ruta-biker-sync.onrender.com',
          origin: 'https://ruta-biker-sync.onrender.com',
          'access-control-request-method': 'POST',
          'x-forwarded-proto': 'http'
        }
      });
      expect(res.statusCode).not.toBe(307);
      expect(res.headers.location).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('Test 9: petición sin cabecera host válida (vacía) con x-forwarded-proto: http en producción no redirige', async () => {
    const app = await buildApp({
      db: createStubDb(),
      env: createProdEnv()
    });
    await app.ready();
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/',
        headers: {
          host: '   ',
          'x-forwarded-proto': 'http'
        }
      });
      expect(res.statusCode).not.toBe(307);
      expect(res.headers.location).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('Test 10: petición sin x-forwarded-proto en producción no redirige (tráfico interno)', async () => {
    const app = await buildApp({
      db: createStubDb(),
      env: createProdEnv()
    });
    await app.ready();
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/',
        headers: { host: 'ruta-biker-sync.onrender.com' }
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers.location).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('Test 11: host malformado o URL con CRLF/%0d%0a no inyecta cabeceras ni genera redirect abierto', async () => {
    const app = await buildApp({
      db: createStubDb(),
      env: createProdEnv()
    });
    await app.ready();
    try {
      const badHost = await app.inject({
        method: 'GET',
        url: '/',
        headers: {
          host: 'evil.com@ruta-biker-sync.onrender.com/path',
          'x-forwarded-proto': 'http'
        }
      });
      expect(badHost.statusCode).not.toBe(307);
      expect(badHost.headers.location).toBeUndefined();

      const openRedirect = await app.inject({
        method: 'GET',
        url: '//evil.com/phish',
        headers: {
          host: 'ruta-biker-sync.onrender.com',
          'x-forwarded-proto': 'http'
        }
      });
      expect(openRedirect.statusCode).not.toBe(307);
      expect(openRedirect.headers.location).toBeUndefined();

      const encodedCrlf = await app.inject({
        method: 'GET',
        url: '/?next=ok%0d%0aX-Injected:yes',
        headers: {
          host: 'ruta-biker-sync.onrender.com',
          'x-forwarded-proto': 'http'
        }
      });
      expect(encodedCrlf.statusCode).not.toBe(307);
      expect(encodedCrlf.headers.location).toBeUndefined();
      expect(encodedCrlf.headers['x-injected']).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('Test 12: preserva íntegramente el query string en la cabecera Location del redirect 307', async () => {
    const app = await buildApp({
      db: createStubDb(),
      env: createProdEnv()
    });
    await app.ready();
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/rodadas?country=VE&limit=20',
        headers: {
          host: 'ruta-biker-sync.onrender.com',
          'x-forwarded-proto': 'http'
        }
      });
      expect(res.statusCode).toBe(307);
      expect(res.headers.location).toBe('https://ruta-biker-sync.onrender.com/rodadas?country=VE&limit=20');
    } finally {
      await app.close();
    }
  });
});
