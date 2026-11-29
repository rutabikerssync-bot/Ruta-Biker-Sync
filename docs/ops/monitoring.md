# Monitoreo externo — UptimeRobot / BetterStack

## Qué vigilar

| Señal | Endpoint | Éxito | Fallo |
|---|---|---|---|
| Salud extendida | `GET https://ruta-biker-sync.onrender.com/v1/ops/health` | `200` con `checks.db="ok"` | `503` o `checks.db="error"` |
| Sonda pública básica | `GET https://ruta-biker-sync.onrender.com/health` | `200 {"status":"ok","db":"ok"}` | cualquier otro código |
| Señales de riesgo | `GET https://ruta-biker-sync.onrender.com/v1/ops/alerts` | `200` con `sos`, `rateLimit`, `ugcSla`, `support` y `routes` | cualquier otro código; umbral de alerta: `sos.active > 0` o `ugcSla.oldestPendingHours > 24` |

`/v1/ops/health` **está protegido** con `ADMIN_API_KEY`: el monitor debe enviar la cabecera `x-admin-key`. `/health` sigue público para una comprobación mínima sin secretos. No se debe publicar la clave en el dashboard del monitor ni en logs.

## Configuración en UptimeRobot

1. Crear un monitor de tipo **HTTP(S)** con la URL `https://ruta-biker-sync.onrender.com/v1/ops/health`.
2. En *Advanced options*, añadir la cabecera personalizada:
   - Header name: `x-admin-key`
   - Header value: `<ADMIN_API_KEY>` (guardada como variable secreta del monitor; nunca en el repositorio).
3. Marcar como "DOWN" cuando:
   - el código sea distinto de `200`, **o**
   - el cuerpo no contenga `"status":"ok"`.
4. Intervalo recomendado: **5 minutos**. Si hay varios monitores, escalonarlos para no concentrar carga.
5.Alertas: correo/Slack al primer fallo; segunda alerta tras 2 falling intervals para evitar ruido por reinicios de Render.

## Configuración en BetterStack (Uptime)

1. Crear un *HTTP monitor* apuntando al mismo endpoint.
2. En **Request headers**, añadir `x-admin-key: <ADMIN_API_KEY>`.
3. *Expected status code*: `200`.
4. *Response assertions*: JSON path `status` = `ok` y `checks.db` = `ok`.
5. Intervalo: 5 min; *regions*: al menos 2 para distinguir caída global de latencia regional.
6. Política de incidentes: `503` = incidente; `200` con `checks.pool.status="unknown"` = aviso informativo, no incidente (significa que `pg_stat_activity` no estuvo disponible, no que la BD cayó).

## Cómo interpretar la respuesta

```json
{
  "status": "ok",
  "version": "1.0.0",
  "uptimeSeconds": 12345,
  "generatedAt": "2026-11-29T12:00:00.000Z",
  "checks": {
    "db": "ok",
    "pool": {
      "status": "ok",
      "total": 6,
      "active": 1,
      "idle": 5,
      "idleInTransaction": 0,
      "maxConnections": 100,
      "configuredMax": 50,
      "withinLimit": true
    },
    "redis": { "configured": false, "status": "not_applicable" }
  }
}
```

- `status="degraded"` y `checks.db="error"` → la BD no responde; el endpoint devuelve `503`.
- `checks.pool.withinLimit=false` → hay más conexiones en esta BD que el `max` configurado del pool (`OPS_POOL_MAX`, por defecto 50). También produce `503`.
- `checks.pool.status="unknown"` → no se pudo leer `pg_stat_activity`; **no** cambia el código de salud por sí solo.
- `redis.status="not_applicable"` → el stack no usa Redis. Si `REDIS_URL` existe, el estado es `unknown` porque no hay sonda Redis instrumentada; no se reporta un falso `ok`.
- `uptimeSeconds` reinicia cuando el contenedor de Render se reinicia. Un reinicio no es un incidente de BD; correlacionarlo con los logs de Render.

## Métricas y complemento del panel

El panel unificado `/soportAdminrbs?tab=ops` consulta `GET /v1/ops/metrics` cada 30 s. Esas métricas se pierden al reiniciar el proceso: para tendencias históricas hay que tomar muestras externamente (por ejemplo, el propio BetterStack o un cron que guarde la respuesta) o usar la evidencia de k6 ya documentada en `docs/optimization/certificacion_k6_20261129.md`.

## Verificación manual rápida

```powershell
$env:ADMIN_API_KEY='...'
curl.exe -s -o NUL -w "%{http_code}`n" -H "x-admin-key: $env:ADMIN_API_KEY" https://ruta-biker-sync.onrender.com/v1/ops/health
curl.exe -s -H "x-admin-key: $env:ADMIN_API_KEY" https://ruta-biker-sync.onrender.com/v1/ops/metrics
```

Sin clave debe devolver `401 UNAUTHORIZED_OPS`; con clave inválida también `401`. Eso confirma que el monitor necesita la cabecera y que la ruta no está expuesta.
