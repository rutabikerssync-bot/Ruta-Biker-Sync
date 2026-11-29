# Certificación de rendimiento con k6 — 2026-11-29

Certificación posterior a las optimizaciones P1–P5 (`statement_timeout`/`query_timeout`, pool único, batches `ANY`/`unnest`, límites + keyset y tipado de `connect()`). Las corridas de certificación se ejecutaron contra el despliegue productivo de Render; el A/B local se ejecutó secuencialmente contra la misma base de pruebas para evitar contaminación de CPU y PostgreSQL.

## 1. Conclusión

**La app certifica P95=281.98ms, error rate=0.00% bajo 100 VUs (usuarios virtuales)** durante el Load Test de 10 minutos contra `https://ruta-biker-sync.onrender.com`.

El escenario de estrés escalonado 100 → 200 → 300 VUs **no** certifica: `p(95)=989.09ms` supera el SLO de 500 ms y k6 termina con `exit=99`, aunque `http_req_failed=0.00%` y `p(99)=1.19s` sí cumplen. Al aislar niveles, el último nivel que cumple todos los umbrales es **150 VUs** (`p95=422.19ms`) y el primero que falla es **200 VUs** (`p95=690.73ms`). Por tanto, el techo real medido de cumplimiento SLO en la configuración actual de Render está entre 150 y 200 VUs; no se extrapola por encima de ese rango.

No se modificaron GATT, cifrado, `HeartbeatFrame`, voz ni la lógica de liderazgo (`group_leaders`, `canPublishClubRoute`).

## 2. Entorno y verificación del despliegue

| Ítem | Valor |
|---|---|
| URL certificada | `https://ruta-biker-sync.onrender.com` (no localhost) |
| Cliente de carga | k6 v1.6.0, ejecución local |
| Script final | `stress-tests/certificacion_k6.js` |
| Código anterior (A/B) | worktree en `940400a` (`perf(admin): make ILIKE searches sargable`), servidor local `:3001` |
| Código actual (A/B) | `HEAD=93d9104719e64b497bb7cae75f55e4487102bd25`, servidor local `:3002` |
| Base A/B | `postgresql://rbs:rbs_dev_password@172.26.233.96:5433/rbs_test`, la misma para ambos servidores |
| Configuración del pool | `max: 50`, `min: 5`, `statement_timeout: 15000`, `query_timeout: 20000` (`backend/src/db/pool.ts`) |
| Evidencia de P4 en Render | `/health` → `200 {"status":"ok","db":"ok"}`; `/v1/groups/e925d836-…/members?limit=1` devuelve `nextCursor`/`leadersNextCursor` |
| Pool único en Render | Verificado en código y tests del repo (commit `e68b5ad`, `runtime_single_pool.test.ts`); en Render solo se infiere por la huella de P4 y por la ausencia de errores de conexión/timeout. No se pudo confirmar directamente por API. |
| CPU/memoria y logs de Render | **No disponibles**: `GET https://api.render.com/v1/services` responde `401` (`stress-tests/render_api_metrics_attempt_20261129.log`). No se estiman valores. |

Los endpoints usados son de solo lectura (`/health`, `/v1/app/version`, `/v1/groups`, `/v1/groups/:id/members`, `/v1/sos/nearby`). Cada VU usa un `x-user-id` sintético para no concentrar el límite de 10 000 req/min por usuario.

## 3. Script K6 final

Ruta: `stress-tests/certificacion_k6.js`. Los umbrales son exactamente los solicitados y k6 devuelve `99` cuando se cruzan.

```js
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
```

Comandos ejecutados:

```powershell
k6 run --summary-export=stress-tests/results_certificacion_load_20261129.json stress-tests/certificacion_k6.js
k6 run -e SCENARIO=stress --summary-export=stress-tests/results_certificacion_stress_20261129.json stress-tests/certificacion_k6.js
k6 run -e SCENARIO=stress -e TARGET_VU=150 --summary-export=stress-tests/results_stress_150_20261129.json stress-tests/certificacion_k6.js
k6 run -e SCENARIO=stress -e TARGET_VU=200 --summary-export=stress-tests/results_stress_200_20261129.json stress-tests/certificacion_k6.js
k6 run -e BASE_URL=http://localhost:3001 -e EXPECT_KEYSET=0 --summary-export=stress-tests/results_ab_before_20261129.json stress-tests/ab_k6.js
k6 run -e BASE_URL=http://localhost:3002 -e EXPECT_KEYSET=1 --summary-export=stress-tests/results_ab_after_20261129.json stress-tests/ab_k6.js
```

> En `--summary-export`, `thresholds: true` significa que el umbral fue **cruzado/fallido** y `false` que pasó; la fuente de verdad es el bloque `THRESHOLDS` de consola y el exit code.

## 4. Salida completa de umbrales (`THRESHOLDS`)

La salida íntegra de cada corrida está en los archivos `run_*.log` indicados.

### 4.1 Load Test — 100 VUs / 10 min — PASS

`stress-tests/run_certificacion_load_20261129.log` · `stress-tests/exit_certificacion_load_20261129.txt`

```
  █ THRESHOLDS 

    http_req_duration
    ✓ 'p(95)<500' p(95)=281.98ms
    ✓ 'p(99)<1500' p(99)=414.27ms

    http_req_failed
    ✓ 'rate<0.01' rate=0.00%

K6_EXIT=0
```

### 4.2 Stress escalonado 100 → 200 → 300 — FAIL

`stress-tests/run_certificacion_stress_20261129.log` · `stress-tests/exit_certificacion_stress_20261129.txt`

```
  █ THRESHOLDS 

    http_req_duration
    ✗ 'p(95)<500' p(95)=989.09ms
    ✓ 'p(99)<1500' p(99)=1.19s

    http_req_failed
    ✓ 'rate<0.01' rate=0.00%

k6 : time="2026-11-29T05:52:38-04:00" level=error msg="thresholds on metrics 'http_req_duration' have been crossed"
K6_EXIT=99
```

### 4.3 Nivel aislado 150 VUs / 3 min — PASS

`stress-tests/run_stress_150_20261129.log` · `stress-tests/exit_stress_150_20261129.txt`

```
  █ THRESHOLDS 

    http_req_duration
    ✓ 'p(95)<500' p(95)=422.19ms
    ✓ 'p(99)<1500' p(99)=616.13ms

    http_req_failed
    ✓ 'rate<0.01' rate=0.00%

K6_EXIT=0
```

### 4.4 Nivel aislado 200 VUs / 3 min — FAIL

`stress-tests/run_stress_200_20261129.log` · `stress-tests/exit_stress_200_20261129.txt`

```
  █ THRESHOLDS 

    http_req_duration
    ✗ 'p(95)<500' p(95)=690.73ms
    ✓ 'p(99)<1500' p(99)=893.24ms

    http_req_failed
    ✓ 'rate<0.01' rate=0.00%

k6 : time="2026-11-29T05:55:49-04:00" level=error msg="thresholds on metrics 'http_req_duration' have been crossed"
K6_EXIT=99
```

## 5. Resultados

### 5.1 Certificación contra Render

| Prueba | VUs | Duración | Requests | p95 | p99 | Error rate | Checks | `timeouts_sos` (>1.5 s) | Exit |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Load | 100 | 10m00.9s | 137 174 | 281.98 ms | 414.27 ms | 0.00 % | 140 216/140 216 | 0 | 0 |
| Stress escalonado | 100 → 200 → 300 | 9m31.2s | 144 982 | 989.09 ms | 1.19 s | 0.00 % | 147 972/147 972 | 61 | 99 |
| Stress aislado | 150 | 3m00.5s | 44 721 | 422.19 ms | 616.13 ms | 0.00 % | 45 670/45 670 | 8 | 0 |
| Stress aislado | 200 | 3m01.2s | 46 473 | 690.73 ms | 893.24 ms | 0.00 % | 47 446/47 446 | 3 | 99 |

`timeouts_sos` cuenta respuestas del endpoint SOS con duración mayor a 1.5 s; no son fallos HTTP (`http_req_failed` sigue en 0.00 %). En el stress escalonado aparecieron 61 muestras, correlacionadas con la degradación de p95 al llegar a 200–300 VUs.

### 5.2 Tabla de entregable

| Métrica | Load Test (100 VUs / 10 min) | Stress Test (100 → 200 → 300 VUs) | SLO | PASS/FAIL |
|---|---:|---:|---|---|
| `http_req_duration` p95 | 281.98 ms | 989.09 ms | < 500 ms | PASS / FAIL |
| `http_req_duration` p99 | 414.27 ms | 1.19 s | < 1500 ms | PASS / PASS |
| `http_req_failed` | 0.00 % (0/137 174) | 0.00 % (0/144 982) | < 1 % | PASS / PASS |
| Checks | 140 216/140 216 | 147 972/147 972 | 100 % | PASS / PASS |
| Exit code | 0 | 99 | 0 | PASS / FAIL |
| `timeouts_sos` (>1.5 s) | 0 | 61 | referencia | n/a / observación |

### 5.3 Antes vs después (A/B local secuencial)

Misma base `rbs_test`, mismos datos semilla, 50 VUs durante 2 minutos, ejecutado en serie para no solapar carga. Script: `stress-tests/ab_k6.js`.

| Métrica | Antes (`940400a`, :3001) | Después (`93d9104`, :3002) | SLO | PASS/FAIL |
|---|---:|---:|---|---|
| `http_req_duration` p95 | 2.53 ms | 2.58 ms | < 500 ms | PASS / PASS |
| `http_req_duration` p99 | 3.37 ms | 3.48 ms | < 1500 ms | PASS / PASS |
| `http_req_failed` | 0.00 % | 0.00 % | < 1 % | PASS / PASS |
| Checks | 18 429/18 429 | 18 798/18 798 | 100 % | PASS / PASS |
| Throughput | 153.20 req/s | 152.92 req/s | n/d | n/a |
| Conexiones PG totales (muestra) | 4–6 | 6–10 | ≤ 50 (`max`) | PASS / PASS |
| Conexiones PG activas (muestra) | 1–2 | 1–2 | ≤ 50 (`max`) | PASS / PASS |

La diferencia de p95 es `+0.05 ms` (~1.9 %) y la de p99 `+0.11 ms`; está dentro de la variabilidad local y la rama "después" ejecuta un check adicional de keyset P4. **No hay regresión material**, pero tampoco se reclama mejora de latencia a 50 VUs: el beneficio de P1–P5 se observa al sostener concurrencia alta en Render, donde el load de 100 VUs/10 min cumple con margen (`p95=281.98 ms`).

### 5.4 Monitorización

| Evidencia | Resultado |
|---|---|
| `stress-tests/health_monitor_render_20261129_spaced.log` | 20/20 muestras `HTTP 200`; latencia 0.222–0.447 s, promedio 0.261 s |
| `stress-tests/health_monitor_render_stress150_20261129.log` | 12/12 muestras `HTTP 200` durante el nivel de 150 VUs; 0.230–0.488 s, promedio 0.345 s |
| `stress-tests/pg_pool_monitor_before_20261129.log` | 29 muestras; total 4–6 conexiones, activas 1–2, `idle in transaction` máximo 0 |
| `stress-tests/pg_pool_monitor_after_20261129.log` | 29 muestras; total 6–10 conexiones, activas 1–2, `idle in transaction` máximo 0 |
| Logs Fastify locales (`k6_baseline_server.log`, `k6_after_server.log`) | 0 coincidencias de `Query read timeout`, `57014` ni `timeout` |
| CPU/memoria y logs de Render | No verificables: API 401 (`stress-tests/render_api_metrics_attempt_20261129.log`) |

Las conexiones observadas localmente se mantuvieron muy por debajo de `max=50` del pool y de `max_connections=100` de PostgreSQL. En Render no se pudo tomar la misma muestra por falta de acceso a la API; por eso el techo se define con las métricas de k6 y `/health`, no con métricas internas de proceso.

## 6. Techo real y criterio de certificación

- **Certificado**: 100 VUs sostenidos 10 minutos en Render (load) y 150 VUs durante 3 minutos en estrés aislado.
- **La app soporta 150 VUs antes de fallar**; el primer incumplimiento medido aparece a 200 VUs (`p95=690.73ms > 500ms`, `exit=99`, sin errores HTTP ni 5xx).
- El fallo es una **degradación controlada de latencia**, no una caída ni un `503`: `http_req_failed=0.00 %`, 0 respuestas 5xx, todos los checks en verde y `/health` sigue respondiendo `200` durante la prueba.
- **Nivel 300 VUs**: incluido en el escenario escalonado; `p95=989.09ms`, `exit=99`, 61 respuestas SOS por encima de 1.5 s. No se ejecutó un nivel 300 aislado porque el fallo ya estaba localizado en 200 VUs.
- **Conclusión operativa**: cumplir los SLOs requiere mantenerse por debajo de 200 VUs en la configuración actual de Render. Para elevar el techo haría falta una nueva medición después de ajustar capacidad/pool; no se afirma un número superior sin evidencia.

## 7. Índice de evidencia

- Scripts: `stress-tests/certificacion_k6.js`, `stress-tests/ab_k6.js`, `stress-tests/monitor_pg_pool.mjs`.
- Salidas k6: `stress-tests/run_certificacion_load_20261129.log`, `run_certificacion_stress_20261129.log`, `run_stress_150_20261129.log`, `run_stress_200_20261129.log`, `run_ab_before_20261129.log`, `run_ab_after_20261129.log`.
- Métricas exportadas: `stress-tests/results_*.json` con los mismos sufijos.
- Exit codes: `stress-tests/exit_*_20261129.txt` (`K6_EXIT=0` en load/150/A/B; `K6_EXIT=99` en stress escalonado y 200).
- Monitorización: `stress-tests/health_monitor_render_20261129_spaced.log`, `health_monitor_render_stress150_20261129.log`, `pg_pool_monitor_before_20261129.log`, `pg_pool_monitor_after_20261129.log`, `render_api_metrics_attempt_20261129.log`.

Commit atómico: solo scripts, evidencia y este documento; sin `amend` ni `push`.
