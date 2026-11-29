/**
 * Certificación de rendimiento post-optimización (P1-P5).
 *
 * Uso:
 *   k6 run stress-tests/certificacion_k6.js
 *   k6 run -e SCENARIO=load stress-tests/certificacion_k6.js
 *   k6 run -e SCENARIO=stress -e TARGET_VU=100 stress-tests/certificacion_k6.js
 *
 * El exit code es distinto de 0 cuando cualquier threshold falla (k6 usa 99).
 * Todos los endpoints son de solo lectura: la prueba no escribe en producción.
 */
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';

const BASE_URL = (__ENV.BASE_URL || 'https://ruta-biker-sync.onrender.com').replace(/\/$/, '');
const SCENARIO = __ENV.SCENARIO || 'load';
const TARGET_VU = Number(__ENV.TARGET_VU || 0);
const GROUP_ID =
  __ENV.GROUP_ID || 'e925d836-2283-4815-8199-372c51cf30f9';
const LEADER_ID =
  __ENV.LEADER_ID || 'eed6e317-5488-459c-80fa-e2e284afeac2';
// En el baseline (código anterior) el campo nextCursor no existe todavía.
const EXPECT_KEYSET = __ENV.EXPECT_KEYSET !== '0';

const rateLimited429 = new Counter('rate_limited_429');
const http5xx = new Counter('http_5xx');
const timeouts = new Counter('timeouts_sos');

// Un UUID sintético por VU evita concentrar el límite global de 10 000 req/min
// de @fastify/rate-limit en un solo x-user-id. Los endpoints usados responden
// 200 con listas vacías para usuarios no registrados (verificado en Render).
function vuUserId() {
  return `00000000-0000-4000-8000-${String(__VU).padStart(12, '0')}`;
}

function loadStages() {
  return [
    { duration: '1m', target: 100 },
    { duration: '8m', target: 100 },
    { duration: '1m', target: 0 }
  ];
}

function stressStages() {
  if (TARGET_VU > 0) {
    return [
      { duration: '30s', target: TARGET_VU },
      { duration: '2m', target: TARGET_VU },
      { duration: '30s', target: 0 }
    ];
  }
  return [
    { duration: '1m', target: 100 },
    { duration: '2m', target: 100 },
    { duration: '1m', target: 200 },
    { duration: '2m', target: 200 },
    { duration: '1m', target: 300 },
    { duration: '2m', target: 300 },
    { duration: '30s', target: 0 }
  ];
}

export const options = {
  scenarios: {
    default: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: SCENARIO === 'stress' ? stressStages() : loadStages(),
      gracefulRampDown: '20s',
      gracefulStop: '20s'
    }
  },
  thresholds: {
    // SLOs de certificación (TAREA 1).
    'http_req_failed': ['rate<0.01'],
    'http_req_duration': ['p(95)<500', 'p(99)<1500']
  }
};

function get(path, tag, headers) {
  const res = http.get(`${BASE_URL}${path}`, {
    headers,
    tags: { endpoint: tag, scenario: SCENARIO }
  });
  if (res.status === 429) rateLimited429.add(1);
  if (res.status >= 500) http5xx.add(1);
  return res;
}

export default function () {
  const headers = {
    'x-user-id': vuUserId(),
    'Content-Type': 'application/json'
  };

  let res = get('/health', 'health');
  check(res, { 'health 200': (r) => r.status === 200 });

  res = get('/v1/app/version', 'version');
  check(res, { 'version 200': (r) => r.status === 200 });

  res = get('/v1/groups', 'groups', headers);
  check(res, { 'groups 200': (r) => r.status === 200 });

  // Consulta que ejerce los límites/cursor de P4, a baja frecuencia para no
  // agotar el límite por x-user-id del líder real.
  if (__VU % 10 === 0) {
    res = get(`/v1/groups/${GROUP_ID}/members?limit=50`, 'members', {
      ...headers,
      'x-user-id': LEADER_ID
    });
    const checks = { 'members 200': (r) => r.status === 200 };
    if (EXPECT_KEYSET) {
      checks['members keyset P4'] = (r) => {
        try {
          const body = JSON.parse(r.body);
          return typeof body.nextCursor === 'string' || body.nextCursor === null;
        } catch {
          return false;
        }
      };
    }
    check(res, checks);
  }

  res = get('/v1/sos/nearby?lat=10.35&lng=-67.04&radiusKm=5', 'sos', headers);
  check(res, { 'sos 200': (r) => r.status === 200 });
  if (res.timings && res.timings.duration > 1500) timeouts.add(1);

  sleep(1);
}
