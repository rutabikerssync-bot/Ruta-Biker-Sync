# Centro de Mando `/ops` — Guía de uso

Módulo nuevo de operaciones. **No modifica** el panel `/admin` existente: sus rutas, HTML y JS siguen intactos.

## Acceso

1. Abrir `https://ruta-biker-sync.onrender.com/ops/` (o `http://localhost:3000/ops/` en desarrollo).
2. Introducir `ADMIN_API_KEY` y pulsar **Guardar clave**. La clave se guarda solo en `localStorage` del navegador (`rbs_ops_key`).
3. La página consulta `/v1/ops/*` con la cabecera `x-admin-key`. Sin clave válida, muestra el error en lugar de inventar datos.

La página se actualiza automáticamente cada **30 s**; el botón **Actualizar ahora** fuerza una lectura inmediata.

## Qué muestra

| Sección | Fuente real |
|---|---|
| Estado de salud | `GET /v1/ops/health`: DB, conexiones del pool, Redis (no aplica), uptime y versión. Rojo si DB o pool fallan. |
| Métricas en vivo | `GET /v1/ops/metrics`: p95, p99, peticiones/minuto, error rate y conexiones PG activas. |
| Reportes UGC pendientes | `GET /v1/ops/ugc/reports`: botones **Aprobar**, **Rechazar** y **Bloquear usuario**. Marca reportes con más de 24 h. |
| Usuarios bloqueados | `GET /v1/ops/ugc/blocked`: botón **Desbloquear**. |
| Rodadas públicas | `GET /v1/ops/rides/public`: indicador `REVISAR` cuando título o descripción contienen contenido objetable. |

## Endpoints

Todos requieren `x-admin-key: <ADMIN_API_KEY>` (o `Authorization: Bearer <ADMIN_API_KEY>`). Sin clave o con clave inválida responden `401 UNAUTHORIZED_OPS`.

| Método | Ruta | Respuesta |
|---|---|---|
| `GET` | `/v1/ops/health` | `200` operativo / `503` si DB caída o pool fuera de límite. Incluye `db`, `pool`, `redis`, `uptimeSeconds`, `version`. |
| `GET` | `/v1/ops/metrics` | `p95`, `p99`, `requests.lastMinute`, `errorRatePctLastMinute`, `connections`. |
| `GET` | `/v1/ops/ugc/reports?limit=50` | Reportes en estado `open`/`reviewing`/`escalated`, con `ageHours` y `overdue`. |
| `POST` | `/v1/ops/ugc/reports/:id/resolve` | `{ "action": "approve" \| "reject" \| "block_user", "notes": "..." }`. `409` si ya resuelto. |
| `GET` | `/v1/ops/ugc/blocked?limit=50` | Usuarios `suspended` con razón y fecha de bloqueo UGC. |
| `POST` | `/v1/ops/ugc/block` | `{ "userId": "<uuid>", "reason": "...", "reportId": "<uuid opcional>" }`. |
| `POST` | `/v1/ops/ugc/unblock` | `{ "userId": "<uuid>", "notes": "..." }`. |
| `GET` | `/v1/ops/rides/public?limit=50` | Rodadas de `public_ride_listings` con `requiresReview` y `matchedFields`. |

Ejemplo:

```bash
curl.exe -H "x-admin-key: $env:ADMIN_API_KEY" `
  https://ruta-biker-sync.onrender.com/v1/ops/health
```

## Notas de precisión

- Las latencias se miden **en el proceso** con hooks de Fastify; la ventana es de 5 minutos y se conservan hasta 20 000 muestras. Al reiniciar el proceso se pierden: si no hay muestras, `p95`/`p99` valen `null`.
- `requests.lastMinute` y `errorRatePctLastMinute` cuentan las peticiones observadas en el último minuto (HTTP ≥ 400 = fallo).
- `connections.total` viene de `pg_stat_activity` para la BD actual; `configuredMax` (50) debe coincidir con `max` de `src/db/pool.ts`. Si `pg_stat_activity` no está disponible, el campo es `unknown` y **no** hace fallar health.
- No hay Redis en el stack: `redis.status = "not_applicable"`. Si se configura `REDIS_URL`, se reporta `unknown` con una nota; no se finge un chequeo que no existe.
- El bloqueo UGC usa `users.status = 'suspended'` como fuente de verdad y deja razón/auditoría en `admin_audit_logs` (`UGC_USER_BLOCKED` / `UGC_USER_UNBLOCKED`).

## Archivos

- Backend: `backend/src/lib/ops.ts`, `backend/src/lib/opsMetrics.ts`, registro en `backend/src/app.ts`.
- Panel: `backend/public/ops/index.html`, `app.js`, `styles.css`.
- Tests: `backend/test/ops_endpoints.test.ts`, `backend/test/ops_dashboard.test.ts`.
- Política UGC: [ugc_moderation.md](./ugc_moderation.md).
- Monitoreo externo: [monitoring.md](./monitoring.md).
