# Seguridad de datos — verificación durante la optimización

Fecha: 2026-11-29. Alcance: solo se verificó que los cambios de rendimiento **no debiliten** el aislamiento existente. No se modificó cifrado, GATT, `HeartbeatFrame` ni voz.

## 1. Privilegios del rol de aplicación / CI

Verificado en `rbs_bench` con `select rolsuper, rolbypassrls, rolcreatedb from pg_roles`:

| Rol | `rolsuper` | `rolbypassrls` | `rolcreatedb` |
|---|---|---|---|
| `rbs` | `f` | `f` | `f` |

El rol creado en `.github/workflows/ci.yml` es `NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`. Los EXPLAIN se ejecutaron con ese mismo rol, por lo que las políticas RLS se aplicaron de verdad (no se usó `postgres` ni `BYPASSRLS`).

## 2. Cobertura RLS

| Tabla | RLS | Políticas | Observación |
|---|---|---|---|
| `club_routes` | `ENABLE` + `FORCE` | `routes_read`, `routes_write`, … (`0017`, `0018`, `0020`) | Aislamiento por `group_id` del club + `auth.uid()` |
| `club_route_rsvps` | `ENABLE` + `FORCE` | `rsvps_read`, `rsvps_write` (`0017`, `0020`) | Aislamiento por ruta/grupo |
| `users`, `groups`, `memberships`, `rides` | **Sin RLS** | — | El aislamiento depende de los filtros de cada endpoint |

`auth.uid()` se define como:

```sql
NULLIF(current_setting('app.user_id', true), '')::uuid
```

y `backend/src/db/withUserDb.ts:16-19` lo fija por transacción con `set_config(..., true)` (`LOCAL`). Es correcto: no hay fuga entre requests del pool.

### Impacto de los índices nuevos sobre RLS

Ninguno. Los índices parciales (`WHERE kind='leader'`, `WHERE status='active'`, etc.) solo reducen el conjunto de filas candidatas; **no alteran la evaluación de políticas**. La consulta Q08 se midió con `rbs` y mostró los 21 subplanes de política, confirmando que RLS se ejecutó.

### Hallazgo: complejidad de política (no corregido)

`rsvps_read` en `0020_ride_lifecycle.sql:20-27` usa varios `OR` con subconsultas a `club_routes`, `group_leaders` y `memberships`. En el plan aparecen `SubPlan 1/3/5/7/15/17/19/21`. El riesgo no es de confidencialidad sino de coste y de legibilidad. Cualquier simplificación debe hacerse en una revisión separada con tests de autorización.

## 3. Autenticación de conexión

- `pg_hba.conf` usa `scram-sha-256` para todas las reglas TCP; no hay `md5`, `trust` ni contraseñas en claro.
- Regla abierta `0.0.0.0/0` detectada; detalle y propuesta en [`postgresql_config.md §3`](postgresql_config.md).
- No se crearon roles nuevos ni se concedieron privilegios durante la optimización.

## 4. Filtrado tenant — huecos documentados

| Endpoint | Situación | Riesgo / nota |
|---|---|---|
| `/v1/revocations` (`app.ts:5017`) | `?groupId=` opcional; sin él devuelve todas las revocaciones | Requiere `requireUserId` pero no filtra por club. Recomendación: exigir `groupId` o derivarlo del usuario |
| `/v1/community/manifest` (`lib/communityManifest.ts:71`) | `LIMIT 200`, sin país ni grupo | Proyección pública declarada; verificar que `profile_visibility='PUBLIC'` sea suficiente |
| `/v1/sos/nearby` (`app.ts:4286`) | Filtro geográfico + consentimiento, sin país/grupo | Diseño intencional (emergencia); no se tocó |
| Analítica admin (`admin.ts:168-261`) | 7 `COUNT(*)` globales sin filtro | Solo para administradores; documentado |
| Búsquedas admin (`admin.ts:338,541`) | Filtro de país opcional en grupos | Sin filtro devuelve todos los países (esperado en admin) |

No se añadió ni se eliminó ningún filtro: optimizar no debe cambiar el conjunto de filas visibles.

## 5. Cambio `email::text` — análisis de seguridad

`users.email` es `CITEXT` (`0001_init.sql:13`). `ILIKE` ya es case-insensitive; añadir `::text` **no cambia la semántica** de la comparación. La única diferencia es que el operador resuelve a `text ~~* text`, que es exactamente lo que hace CITEXT internamente. No hay cambio en normalized/lowercase ni en el valor almacenado.

## 6. `pg_stat_statements` y exposición de datos

- La extensión se creó solo en `rbs_test` y `rbs_bench`; **no en una base de producción**.
- `pg_stat_statements` normaliza literales, pero conserva comentarios y texto SQL. En un entorno real conviene:
  - limitar `GRANT SELECT ON pg_stat_statements` a roles de observabilidad, y
  - usar `pg_stat_statements.track_utility = off` si se registran DDL con datos sensibles.
- `log_min_duration_statement = 1s` puede escribir parámetros de consultas lentas al log; en producción deben revisarse `log_parameter_max_length` y la rotación de logs.

## 7. Verificación final

- `rbs` sin `BYPASSRLS` → RLS efectivo en los EXPLAIN.
- Ninguna política, `GRANT`, `REVOKE`, `CREATE ROLE` ni constraint modificada.
- Ninguna columna ni tabla eliminada.
- Cifrado, GATT, `HeartbeatFrame` y voz: intactos.
