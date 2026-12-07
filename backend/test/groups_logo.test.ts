import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { issueSessionToken } from '../src/lib/auth.js';
import type { DbExecutor } from '../src/db/pool.js';

const GROUP_PNG_ID = '11111111-1111-4111-8111-111111111111';
const GROUP_EXT_ID = '22222222-2222-4222-8222-222222222222';
const GROUP_NULL_ID = '33333333-3333-4333-8333-333333333333';
const GROUP_SVG_ID = '44444444-4444-4444-8444-444444444444';
const GROUP_HTTP_ID = '55555555-5555-4555-8555-555555555555';
const GROUP_DELETED_ID = '66666666-6666-4666-8666-666666666666';
const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

// 1x1 PNG transparente válido
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const SAMPLE_PNG_DATA_URI = `data:image/png;base64,${SAMPLE_PNG_BASE64}`;
const SAMPLE_PNG_BYTES = Buffer.from(SAMPLE_PNG_BASE64, 'base64');

// Payload grande (~24 KB) para verificar que ?logoMode=url reduce drásticamente el tamaño de GET /v1/groups
const LARGE_JPEG_DATA_URI = `data:image/jpeg;base64,${Buffer.alloc(18_000, 0xab).toString('base64')}`;
const EXTERNAL_LOGO_URL = 'https://cdn.example.com/clubs/ruta-bikers.png';
const SVG_DATA_URI = `data:image/svg+xml;base64,${Buffer.from('<svg onload="alert(1)"></svg>').toString('base64')}`;

interface GroupRecord {
  id: string;
  country_code: string;
  name: string;
  logo_url: string | null;
  principal_leader: string;
  status: string;
  tier: string;
  foundation_date: string | null;
  colors_description: string | null;
  club_siglas: string | null;
  tradition_type: string | null;
  directiva_scope: string | null;
  directiva_region: string | null;
  motto: string | null;
  city: string | null;
  profile_version: number;
}

function makeMockDb(): DbExecutor {
  const groups = new Map<string, GroupRecord>([
    [
      GROUP_PNG_ID,
      {
        id: GROUP_PNG_ID,
        country_code: 'VE',
        name: 'Ruta Bikers PNG',
        logo_url: SAMPLE_PNG_DATA_URI,
        principal_leader: USER_ID,
        status: 'active',
        tier: 'RC',
        foundation_date: '2024-01-01',
        colors_description: 'Negro y Oro',
        club_siglas: 'RB',
        tradition_type: 'modern',
        directiva_scope: 'national',
        directiva_region: null,
        motto: 'Siempre unidos',
        city: 'Caracas',
        profile_version: 3
      }
    ],
    [
      GROUP_EXT_ID,
      {
        id: GROUP_EXT_ID,
        country_code: 'CO',
        name: 'Club Externo',
        logo_url: EXTERNAL_LOGO_URL,
        principal_leader: USER_ID,
        status: 'active',
        tier: 'MC',
        foundation_date: null,
        colors_description: null,
        club_siglas: 'CE',
        tradition_type: null,
        directiva_scope: null,
        directiva_region: null,
        motto: null,
        city: 'Bogotá',
        profile_version: 2
      }
    ],
    [
      GROUP_NULL_ID,
      {
        id: GROUP_NULL_ID,
        country_code: 'MX',
        name: 'Club Sin Logo',
        logo_url: null,
        principal_leader: USER_ID,
        status: 'active',
        tier: 'RC',
        foundation_date: null,
        colors_description: null,
        club_siglas: 'CSL',
        tradition_type: null,
        directiva_scope: null,
        directiva_region: null,
        motto: null,
        city: 'CDMX',
        profile_version: 1
      }
    ],
    [
      GROUP_SVG_ID,
      {
        id: GROUP_SVG_ID,
        country_code: 'VE',
        name: 'Club SVG Malicioso',
        logo_url: SVG_DATA_URI,
        principal_leader: USER_ID,
        status: 'active',
        tier: 'RC',
        foundation_date: null,
        colors_description: null,
        club_siglas: 'SVG',
        tradition_type: null,
        directiva_scope: null,
        directiva_region: null,
        motto: null,
        city: null,
        profile_version: 1
      }
    ],
    [
      GROUP_HTTP_ID,
      {
        id: GROUP_HTTP_ID,
        country_code: 'VE',
        name: 'Club HTTP Inseguro',
        logo_url: 'http://insecure.example.com/logo.png',
        principal_leader: USER_ID,
        status: 'active',
        tier: 'RC',
        foundation_date: null,
        colors_description: null,
        club_siglas: 'HTTP',
        tradition_type: null,
        directiva_scope: null,
        directiva_region: null,
        motto: null,
        city: null,
        profile_version: 1
      }
    ],
    [
      GROUP_DELETED_ID,
      {
        id: GROUP_DELETED_ID,
        country_code: 'VE',
        name: 'Club Eliminado',
        logo_url: SAMPLE_PNG_DATA_URI,
        principal_leader: USER_ID,
        status: 'deleted',
        tier: 'RC',
        foundation_date: null,
        colors_description: null,
        club_siglas: 'DEL',
        tradition_type: null,
        directiva_scope: null,
        directiva_region: null,
        motto: null,
        city: null,
        profile_version: 4
      }
    ]
  ]);

  return {
    async query(sql: string, params?: unknown[]) {
      const normalized = sql.replace(/\s+/g, ' ').trim();

      // GET /v1/groups/:id/logo
      if (normalized.includes('FROM groups') && normalized.includes('WHERE id = $1')) {
        const id = String(params?.[0] ?? '');
        const g = groups.get(id);
        if (!g || g.status === 'deleted') {
          return { rows: [], rowCount: 0 };
        }
        return {
          rows: [{ logo_url: g.logo_url, profile_version: g.profile_version }],
          rowCount: 1
        };
      }

      // GET /v1/groups -> ledRes
      if (normalized.includes('FROM group_leaders gl')) {
        return {
          rows: [
            { ...groups.get(GROUP_PNG_ID)!, logo_url: LARGE_JPEG_DATA_URI, is_principal: true },
            { ...groups.get(GROUP_EXT_ID)!, is_principal: false },
            { ...groups.get(GROUP_NULL_ID)!, is_principal: true }
          ],
          rowCount: 3
        };
      }

      // GET /v1/groups -> memberRes
      if (normalized.includes('FROM memberships m')) {
        return {
          rows: [
            {
              ...groups.get(GROUP_PNG_ID)!,
              logo_url: LARGE_JPEG_DATA_URI,
              status_kind: 'active',
              club_role: 'member',
              paid_until: null
            }
          ],
          rowCount: 1
        };
      }

      return { rows: [], rowCount: 0 };
    }
  } as unknown as DbExecutor;
}

describe('GET /v1/groups/:id/logo y opt-in ?logoMode=url (Bloque Logo-A)', () => {
  it('T1: sirve bytes binarios 200 con Content-Type, ETag, Cache-Control y nosniff para logo base64 (sin auth)', async () => {
    const app = await buildApp({ db: makeMockDb(), env: { NODE_ENV: 'test' } });
    try {
      const res = await app.inject({
        method: 'GET',
        url: `/v1/groups/${GROUP_PNG_ID}/logo`
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toBe('image/png');
      expect(res.headers['cache-control']).toBe('public, max-age=86400');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(typeof res.headers.etag).toBe('string');
      expect(String(res.headers.etag)).toContain('v3');
      expect(res.rawPayload.equals(SAMPLE_PNG_BYTES)).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('T2: devuelve 304 Not Modified cuando If-None-Match coincide con el ETag', async () => {
    const app = await buildApp({ db: makeMockDb(), env: { NODE_ENV: 'test' } });
    try {
      const first = await app.inject({
        method: 'GET',
        url: `/v1/groups/${GROUP_PNG_ID}/logo`
      });
      expect(first.statusCode).toBe(200);
      const etag = String(first.headers.etag);

      const cached = await app.inject({
        method: 'GET',
        url: `/v1/groups/${GROUP_PNG_ID}/logo`,
        headers: { 'if-none-match': etag }
      });
      expect(cached.statusCode).toBe(304);
      expect(cached.rawPayload.length).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('T3: devuelve 302 con Location cuando el logo del club es una URL externa https://', async () => {
    const app = await buildApp({ db: makeMockDb(), env: { NODE_ENV: 'test' } });
    try {
      const res = await app.inject({
        method: 'GET',
        url: `/v1/groups/${GROUP_EXT_ID}/logo`
      });
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe(EXTERNAL_LOGO_URL);
    } finally {
      await app.close();
    }
  });

  it('T4: devuelve 404 LOGO_NOT_FOUND cuando logo_url es null, el club no existe o está deleted', async () => {
    const app = await buildApp({ db: makeMockDb(), env: { NODE_ENV: 'test' } });
    try {
      for (const id of [GROUP_NULL_ID, GROUP_DELETED_ID, '99999999-9999-4999-8999-999999999999']) {
        const res = await app.inject({
          method: 'GET',
          url: `/v1/groups/${id}/logo`
        });
        expect(res.statusCode).toBe(404);
        expect(res.json()).toEqual({ error: 'LOGO_NOT_FOUND' });
      }
    } finally {
      await app.close();
    }
  });

  it('T5: rechaza con 404 logos svg+xml y URLs con esquemas inseguros (http://)', async () => {
    const app = await buildApp({ db: makeMockDb(), env: { NODE_ENV: 'test' } });
    try {
      for (const id of [GROUP_SVG_ID, GROUP_HTTP_ID]) {
        const res = await app.inject({
          method: 'GET',
          url: `/v1/groups/${id}/logo`
        });
        expect(res.statusCode).toBe(404);
        expect(res.json()).toEqual({ error: 'LOGO_NOT_FOUND' });
      }
    } finally {
      await app.close();
    }
  });

  it('T6: devuelve 400 INVALID_ID cuando :id no es un UUID válido', async () => {
    const app = await buildApp({ db: makeMockDb(), env: { NODE_ENV: 'test' } });
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/groups/not-a-uuid/logo'
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'INVALID_ID' });
    } finally {
      await app.close();
    }
  });

  it('T7: GET /v1/groups?logoMode=url devuelve URL relativa /v1/groups/:id/logo?v=<version> sin base64', async () => {
    const app = await buildApp({ db: makeMockDb(), env: { NODE_ENV: 'test' } });
    try {
      const { token } = issueSessionToken(USER_ID, 'access');
      const res = await app.inject({
        method: 'GET',
        url: '/v1/groups?logoMode=url',
        headers: { authorization: `Bearer ${token}` }
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).not.toContain('data:image/');
      expect(res.body.length).toBeLessThan(2500);

      const body = res.json() as {
        ledGroups: Array<{ id: string; logoUrl: string | null }>;
        memberGroups: Array<{ id: string; logoUrl: string | null }>;
      };
      expect(body.ledGroups.find((g) => g.id === GROUP_PNG_ID)?.logoUrl).toBe(
        `/v1/groups/${GROUP_PNG_ID}/logo?v=3`
      );
      expect(body.ledGroups.find((g) => g.id === GROUP_EXT_ID)?.logoUrl).toBe(EXTERNAL_LOGO_URL);
      expect(body.ledGroups.find((g) => g.id === GROUP_NULL_ID)?.logoUrl).toBeNull();
      expect(body.memberGroups[0]?.logoUrl).toBe(`/v1/groups/${GROUP_PNG_ID}/logo?v=3`);
    } finally {
      await app.close();
    }
  });

  it('T8: GET /v1/groups sin logoMode (y con logoMode desconocido) mantiene base64 por defecto (retrocompatible)', async () => {
    const app = await buildApp({ db: makeMockDb(), env: { NODE_ENV: 'test' } });
    try {
      const { token } = issueSessionToken(USER_ID, 'access');
      for (const url of ['/v1/groups', '/v1/groups?logoMode=unknown']) {
        const res = await app.inject({
          method: 'GET',
          url,
          headers: { authorization: `Bearer ${token}` }
        });
        expect(res.statusCode).toBe(200);
        const body = res.json() as {
          ledGroups: Array<{ id: string; logoUrl: string | null }>;
          memberGroups: Array<{ id: string; logoUrl: string | null }>;
        };
        expect(body.ledGroups.find((g) => g.id === GROUP_PNG_ID)?.logoUrl).toBe(LARGE_JPEG_DATA_URI);
        expect(body.memberGroups[0]?.logoUrl).toBe(LARGE_JPEG_DATA_URI);
      }
    } finally {
      await app.close();
    }
  });
});
