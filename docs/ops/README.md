# Centro de Mando de Operaciones — Guía de uso

El backend `/v1/ops/*` es un módulo independiente y no altera la lógica de `/admin`. La interfaz se integró de forma **aditiva** en el único backoffice existente: `/soportAdminrbs`, reutilizando su diseño y su clave.

## Acceso

1. Abrir `https://ruta-biker-sync.onrender.com/soportAdminrbs?tab=ops` (o `http://localhost:3000/soportAdminrbs?tab=ops` en desarrollo).
   - La URL antigua `/ops/` queda como redirect ligero a esa misma ruta.
2. En **Ajustes & Conexión API**, introducir `ADMIN_API_KEY` y pulsar **Guardar Clave**. Es la misma clave del panel admin, guardada en `localStorage` como `rbs_admin_key`.
3. Seleccionar **Operaciones & Monitoreo** en el sidebar. La pestaña consulta `/v1/ops/*` con la cabecera `x-admin-key`. Sin clave válida, muestra el error en lugar de inventar datos.

La pestaña se actualiza automáticamente cada **30 s**; el botón **🔄 Actualizar ahora** fuerza una lectura inmediata.

## Qué muestra

| Sección | Fuente real |
|---|---|
| Estado de salud | `GET /v1/ops/health`: DB, conexiones del pool, Redis (no aplica), uptime y versión. Rojo si DB o pool fallan. |
| Métricas en vivo | `GET /v1/ops/metrics`: p95, p99, peticiones/minuto, error rate y conexiones PG activas. |
| Señales de riesgo | `GET /v1/ops/alerts`: SOS activos y tiempo real de resolución, eventos de rate-limit por IP, cumplimiento SLA UGC, tickets críticos/sin respuesta y rutas con más fallos o latencia. |
| Reportes UGC pendientes | `GET /v1/ops/ugc/reports`: botones **Aprobar**, **Rechazar** y **Bloquear usuario**. Marca reportes con más de 24 h. |
| Usuarios bloqueados | `GET /v1/ops/ugc/blocked`: botón **Desbloquear**. |
| Rodadas públicas | `GET /v1/ops/rides/public`: indicador `REVISAR` cuando título o descripción contienen contenido objetable. |

## Endpoints

Todos requieren `x-admin-key: <ADMIN_API_KEY>` (o `Authorization: Bearer <ADMIN_API_KEY>`). Sin clave o con clave inválida responden `401 UNAUTHORIZED_OPS`.

| Método | Ruta | Respuesta |
|---|---|---|
| `GET` | `/v1/ops/health` | `200` operativo / `503` si DB caída o pool fuera de límite. Incluye `db`, `pool`, `redis`, `uptimeSeconds`, `version`. |
| `GET` | `/v1/ops/metrics` | `p95`, `p99`, `requests.lastMinute`, `errorRatePctLastMinute`, `connections`, `byRoute`. |
| `GET` | `/v1/ops/alerts` | `sos`, `rateLimit`, `ugcSla`, `support` y `routes` con las señales de riesgo reales. |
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
- `/v1/ops/alerts` solo consulta datos observados: `sos_events`, `rate_limit_events`, `moderation_reports` + `admin_audit_logs` (`UGC_REPORT_*`), `support_tickets` + `support_ticket_messages`, y la ventana en memoria de `opsMetrics`. Si no hay muestras, devuelve `null` o `0`, nunca un promedio inventado.

## Archivos

- Backend: `backend/src/lib/ops.ts`, `backend/src/lib/opsMetrics.ts`, registro en `backend/src/app.ts`.
- Panel unificado: `backend/public/admin.html` (`tab-ops`), `backend/public/js/admin.js` (enganche de pestaña) y `backend/public/js/ops.js` (cliente `/v1/ops/*`).
- Redirect: `backend/public/ops/index.html` → `/soportAdminrbs?tab=ops`. Ya no hay CSS/JS propios duplicados.
- Tests: `backend/test/ops_endpoints.test.ts`, `backend/test/ops_dashboard.test.ts`.
- Política UGC: [ugc_moderation.md](./ugc_moderation.md).
- Monitoreo externo: [monitoring.md](./monitoring.md).
