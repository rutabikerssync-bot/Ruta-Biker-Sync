/**
 * A/B local secuencial (antes vs después) para la certificación 2026-11-29.
 * Copia del script usado desde C:\Users\ozmar\AppData\Local\Temp\opencode\ab_k6.js.
 *
 * Uso:
 *   k6 run -e BASE_URL=http://localhost:3001 -e EXPECT_KEYSET=0 stress-tests/ab_k6.js
 *   k6 run -e BASE_URL=http://localhost:3002 -e EXPECT_KEYSET=1 stress-tests/ab_k6.js
 */
import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE_URL = __ENV.BASE_URL;
const EXPECT_KEYSET = __ENV.EXPECT_KEYSET !== '0';
const GROUP_ID = 'e925d836-2283-4815-8199-372c51cf30f9';
const LEADER_ID = 'eed6e317-5488-459c-80fa-e2e284afeac2';

export const options = {
  scenarios: {
    default: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [{ duration: '30s', target: 50 }, { duration: '1m', target: 50 }, { duration: '30s', target: 0 }],
      gracefulStop: '10s',
      gracefulRampDown: '10s'
    }
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<500', 'p(99)<1500']
  }
};

function vuUserId() {
  return `00000000-0000-4000-8000-${String(__VU).padStart(12, '0')}`;
}

export default function () {
  const headers = { 'x-user-id': vuUserId(), 'Content-Type': 'application/json' };
  let res = http.get(`${BASE_URL}/health`);
  check(res, { health: (r) => r.status === 200 });
  res = http.get(`${BASE_URL}/v1/app/version`);
  check(res, { version: (r) => r.status === 200 });
  res = http.get(`${BASE_URL}/v1/groups`, { headers });
  check(res, { groups: (r) => r.status === 200 });
  if (__VU % 10 === 0) {
    res = http.get(`${BASE_URL}/v1/groups/${GROUP_ID}/members?limit=50`, {
      headers: { ...headers, 'x-user-id': LEADER_ID }
    });
    const checks = { members: (r) => r.status === 200 };
    if (EXPECT_KEYSET) {
      checks.keyset = (r) => {
        try { return typeof JSON.parse(r.body).nextCursor === 'string'; } catch { return false; }
      };
    }
    check(res, checks);
  }
  res = http.get(`${BASE_URL}/v1/sos/nearby?lat=10.35&lng=-67.04&radiusKm=5`, { headers });
  check(res, { sos: (r) => r.status === 200 });
  sleep(1);
}
