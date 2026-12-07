# Centro de Mando de Operaciones — Guía de uso

El backend `/v1/ops/*` es un módulo independiente y no altera la lógica de `/admin`. La interfaz se integró de forma **aditiva** en el único backoffice existente: `/soportAdminrbs`, reutilizando su diseño y su clave.

## Acceso

1. Abrir `https://ruta-biker-sync.onrender.com/soportAdminrbs?tab=ops` (o `http://localhost:3000/soportAdminrbs?tab=ops` en desarrollo).
   - La URL antigua `/ops/` queda como redirect ligero a esa misma ruta.
2. En el modal de **Sesión & Seguridad**, introducir `ADMIN_API_KEY` e iniciar sesión. El backend (`POST /v1/admin/session`) emite una cookie `HttpOnly; SameSite=Strict` (`rbs_admin_session`, TTL **30 minutos**) y un token CSRF (`rbs_admin_csrf` en `sessionStorage`). **Nunca se guarda `ADMIN_API_KEY` en `localStorage` ni `sessionStorage`.**
3. Seleccionar **Operaciones & Monitoreo** en el sidebar. El panel consulta `/v1/ops/*` con la cookie de sesión (`credentials: 'same-origin'`) y envía `x-csrf-token` en mutaciones. Sin sesión válida, muestra el error en lugar de inventar datos. *(La cabecera legacy `x-admin-key` fue retirada en Issue #15; para monitores automatizados en las 5 rutas `GET` de monitoreo se usa `Authorization: Bearer <OPS_READONLY_TOKEN>`).*

La pestaña se actualiza automáticamente cada **30 s**; el botón **🔄 Actualizar ahora** fuerza una lectura inmediata.

## Qué muestra

| Sección | Fuente real |
|---|---|
| Estado de salud | `GET /v1/ops/health`: DB, conexiones del pool, Redis (no aplica), uptime y versión. Rojo si DB o pool fallan. |
| Métricas en vivo | `GET /v1/ops/metrics`: p95, p99, peticiones/minuto, errores esperados vs. inesperados y conexiones PG activas. |
| Señales de riesgo | `GET /v1/ops/alerts`: SOS activos y tiempo real de resolución, eventos de rate-limit por IP, cumplimiento SLA UGC, tickets críticos/sin respuesta y rutas con más fallos o latencia. |
| Reportes UGC pendientes | `GET /v1/ops/ugc/reports`: botones **Aprobar**, **Rechazar** y **Bloquear usuario**. Marca reportes con más de 24 h. |
| Usuarios bloqueados | `GET /v1/ops/ugc/blocked`: botón **Desbloquear**. |
| Rodadas públicas | `GET /v1/ops/rides/public`: indicador `REVISAR` cuando título o descripción contienen contenido objetable. |

## Clasificación de errores

El cierre del incidente de invitaciones (`docs/ops/incident_invitations_20261129.md`) dejó claro que contar todo `status >= 400` como fallo era engañoso: un `403 LEADER_REQUIRED` es comportamiento esperado y hacía aparecer un 50 % de error rate sin que hubiera fallo del servicio.

| Categoría | Códigos | ¿Cuenta como error rate? | Métrica del panel |
|---|---|---|---|
| Errores esperados | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND` | No | **Errores esperados** |
| Errores inesperados | `500`–`599` (p. ej. `500 INTERNAL_SERVER_ERROR`, `503`) | Sí | **Errores inesperados** |

Los demás `4xx` (`400`, `409`, `429`, …) no entran en ninguna de las dos categorías: siguen sumando en `requests.lastMinute` y en `byRoute[].requests`, pero no se presentan como fallos del servicio.

Ejemplo del incidente: `1 × 201` + `1 × 403 LEADER_REQUIRED` → **Errores esperados 50 %**, **Errores inesperados 0 %**. Antes el panel mostraba 50 % de error rate. En operación normal, sin respuestas `5xx`, la métrica **Errores inesperados** es `0 %`.

Por compatibilidad, `requests.failedLastMinute` y `requests.errorRatePctLastMinute` siguen presentes, pero ahora significan lo mismo que sus homónimos `unexpected*`: solo `5xx`. Lo mismo ocurre con `byRoute[].failed` y `byRoute[].errorRatePct`.

## Endpoints

Todos requieren cookie de sesión `HttpOnly` (`POST /v1/admin/session`, con `x-csrf-token` en mutaciones); adicionalmente las 5 rutas `GET` de monitoreo (`/v1/ops/health`, `/v1/ops/metrics`, `/v1/ops/alerts`, `/v1/ops/snapshot`, `/v1/ops/errors/recent`) aceptan `Authorization: Bearer <OPS_READONLY_TOKEN>`. Sin credencial válida responden `401`.

| Método | Ruta | Respuesta |
|---|---|---|
| `GET` | `/v1/ops/health` | `200` operativo / `503` si DB caída o pool fuera de límite. Incluye `db`, `pool`, `redis`, `uptimeSeconds`, `version`. |
| `GET` | `/v1/ops/metrics` | `p95`, `p99`, `requests.lastMinute`, `requests.expectedErrorsLastMinute`, `requests.expectedErrorRatePctLastMinute`, `requests.unexpectedErrorsLastMinute`, `requests.unexpectedErrorRatePctLastMinute`, `connections`, `byRoute`. |
| `GET` | `/v1/ops/alerts` | `sos`, `rateLimit`, `ugcSla`, `support` y `routes` con las señales de riesgo reales. |
| `GET` | `/v1/ops/ugc/reports?limit=50` | Reportes en estado `open`/`reviewing`/`escalated`, con `ageHours` y `overdue`. |
| `POST` | `/v1/ops/ugc/reports/:id/resolve` | `{ "action": "approve" \| "reject" \| "block_user", "notes": "..." }`. `409` si ya resuelto. |
| `GET` | `/v1/ops/ugc/blocked?limit=50` | Usuarios `suspended` con razón y fecha de bloqueo UGC. |
| `POST` | `/v1/ops/ugc/block` | `{ "userId": "<uuid>", "reason": "...", "reportId": "<uuid opcional>" }`. |
| `POST` | `/v1/ops/ugc/unblock` | `{ "userId": "<uuid>", "notes": "..." }`. |
| `GET` | `/v1/ops/rides/public?limit=50` | Rodadas de `public_ride_listings` con `requiresReview` y `matchedFields`. |
| `POST` | `/v1/ops/app/notify` | `{ "type": "config_updated" \| "app_update", "title": "...", "message": "..." }`. Aviso FCM global a tokens con consentimiento. Detalles en `docs/ops/app_updates.md`. |

Ejemplo:

```bash
curl.exe -H "Authorization: Bearer $env:OPS_READONLY_TOKEN" `
  https://ruta-biker-sync.onrender.com/v1/ops/health
```

## Notas de precisión

- Las latencias se miden **en el proceso** con hooks de Fastify; la ventana es de 5 minutos y se conservan hasta 20 000 muestras. Al reiniciar el proceso se pierden: si no hay muestras, `p95`/`p99` valen `null`.
- `requests.lastMinute` cuenta todas las peticiones observadas en el último minuto. `expectedErrorsLastMinute` y `unexpectedErrorsLastMinute` cuentan solo `401/403/404` y `5xx` respectivamente; sus tasas se calculan sobre `lastMinute`. `errorRatePctLastMinute` es alias de `unexpectedErrorRatePctLastMinute` (error rate real). Con `lastMinute = 0`, las tasas son `null` y el panel muestra `0 %`.
- `connections.total` viene de `pg_stat_activity` para la BD actual; `configuredMax` (50) debe coincidir con `max` de `src/db/pool.ts`. Si `pg_stat_activity` no está disponible, el campo es `unknown` y **no** hace fallar health.
- No hay Redis en el stack: `redis.status = "not_applicable"`. Si se configura `REDIS_URL`, se reporta `unknown` con una nota; no se finge un chequeo que no existe.
- El bloqueo UGC usa `users.status = 'suspended'` como fuente de verdad y deja razón/auditoría en `admin_audit_logs` (`UGC_USER_BLOCKED` / `UGC_USER_UNBLOCKED`).
- `/v1/ops/alerts` solo consulta datos observados: `sos_events`, `rate_limit_events`, `moderation_reports` + `admin_audit_logs` (`UGC_REPORT_*`), `support_tickets` + `support_ticket_messages`, y la ventana en memoria de `opsMetrics`. Si no hay muestras, devuelve `null` o `0`, nunca un promedio inventado.

## Archivos

- Backend: `backend/src/lib/ops.ts`, `backend/src/lib/opsMetrics.ts`, registro en `backend/src/app.ts`.
- Panel unificado: `backend/public/admin.html` (`tab-ops`), `backend/public/js/api.js` (cliente HttpOnly + CSRF) y `backend/public/js/admin/{main,opsPanel,opsErrors}.js`.
- Redirect: `backend/public/ops/index.html` → `/soportAdminrbs?tab=ops`. Ya no hay CSS/JS propios duplicados.
- Tests: `backend/test/ops_endpoints.test.ts`, `backend/test/ops_dashboard.test.ts`, `backend/test/admin_session_hardening.test.ts`.
- Rotación de claves: [admin-key-rotation.md](./admin-key-rotation.md).
- Política UGC: [ugc_moderation.md](./ugc_moderation.md).
- Monitoreo externo: [monitoring.md](./monitoring.md).
