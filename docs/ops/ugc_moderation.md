# Moderación UGC — cumplimiento Google Play

Google Play exige que una app con contenido generado por usuarios (UGC) ofrezca un mecanismo de reporte, permita bloquear usuarios y procese esos reportes en un plazo razonable. Este módulo fija el objetivo operativo en **≤ 24 h** desde que llega el reporte.

## Flujo completo

1. **El usuario reporta** desde la app: `POST /v1/groups/:id/reports` crea una fila en `modification_reports` (en código: `moderation_reports`) con `state='open'`. Si el reportado es líder único, queda `state='escalated'`.
2. **El moderador ve la cola** en la pestaña **Operaciones & Monitoreo** de `/soportAdminrbs?tab=ops` (o `GET /v1/ops/ugc/reports?limit=50`). La consulta solo trae estados `open`, `reviewing` y `escalated`, ordenados por antigüedad. Cada fila muestra `ageHours` y `overdue` cuando supera `slaHours = 24`.
3. **El moderador resuelve**:
   - **Aprobar** → `state='dismissed'`, sin sanción.
   - **Rechazar** → `state='actioned'`, `resolution='ride_removed'`.
   - **Bloquear usuario** → `state='actioned'`, `resolution='platform_suspended'`, `users.status='suspended'` y auditoría `UGC_USER_BLOCKED`.
4. **Bloqueo directo**: `POST /v1/ops/ugc/block` permite bloquear por UGC aunque no exista reporte previo; exige `reason` de 5 a 500 caracteres y registra auditoría.
5. **Desbloqueo**: `POST /v1/ops/ugc/unblock` restaura `status='active'` y deja auditoría `UGC_USER_UNBLOCKED`.
6. **Revisión preventiva**: `GET /v1/ops/rides/public` aplica `containsObjectionableContent` al título y descripción de `public_ride_listings` y marca `requiresReview` para revisión humana. Es un apoyo, no sustituye la moderación humana.
7. **Cumplimiento del SLA**: `GET /v1/ops/alerts` calcula `ugcSla.compliancePct` con los eventos `UGC_REPORT_*` de `admin_audit_logs` y marca `oldestPendingHours` para el reporte pendiente más antiguo.

> Nota: el nombre real de la tabla en la BD y en el código es `moderation_reports` (migración `0001_init.sql`). No existe una tabla `modification_reports`.

## SLA y evidencia

- Objetivo: **resolver cada reporte en ≤ 24 h**. El panel muestra `overdue=true` cuando `ageHours > 24`.
- Cada acción escribe en `admin_audit_logs` con `admin_email`, `action`, `target_type`, `target_id`, `details` (razón, notas, reporte origen) e `ip_address`.
- El estado del usuario es reversible: bloquear y desbloquear no borra el historial de auditoría.
- No se guarda audio, GPS en vive ni contenido cifrado en este flujo: solo el texto del reporte y los identificadores.

## Verificación local

```bash
$env:PG_TEST_URL='postgresql://rbs:rbs_dev_password@127.0.0.1:5433/rbs_test'
cd backend
npm test -- test/ops_endpoints.test.ts
```

Los tests cubren: autenticación de todas las rutas, bloqueo/desbloqueo, resolución de reportes (incluido el rechazo de una segunda resolución con `409`), detección de `overdue` y marcado de contenido objetable.
