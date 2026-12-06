# ADR: `revokedSessionJtis` y `AdminAuthLockoutTracker` en memoria (despliegue single-instance)

- **Estado:** Aceptado (vigente mientras Render opere en 1 sola instancia)
- **Fecha:** 2026-12-06
- **Deuda asociada:** Deuda #3 en [SECURITY_DEBT.md](../../SECURITY_DEBT.md)
- **Archivos involucrados:** `backend/src/app.ts` (`revokedAdminSessionJtis`), `backend/src/lib/adminAuth.ts` (`AdminAuthLockoutTracker`, `pruneExpiredRevokedJtis`), `backend/src/lib/adminSessionRoutes.ts`.

## Contexto

El backoffice administrativo (`/soportAdminrbs`, `/v1/admin/*`, `/v1/ops/*`) utiliza cookies `HttpOnly; SameSite=Strict` firmadas con HMAC-SHA256 (`rbs_admin_session`) con un TTL estricto de **30 minutos (`1800`s)**.

Actualmente, dos estructuras de seguridad del flujo administrativo viven en memoria del proceso Node.js:

1. `revokedSessionJtis: Map<string, number>` (`jti -> expSec`) con purga perezosa (`pruneExpiredRevokedJtis`) y tope acotado (`MAX_REVOKED_SESSIONS = 1000`).
2. `AdminAuthLockoutTracker` (`Map<ip, { count, resetAt }>`, 5 fallos / 15 min, acotado a `10_000` entradas).

## Decisión

**Aceptar el almacenamiento en memoria mientras el backend en Render opere en una única instancia (single-instance).**

### Mitigación y limitación explícita
- Ante un redeploy o reinicio del proceso en Render, se pierden las entradas de `revokedSessionJtis` y los contadores de `AdminAuthLockoutTracker`.
- En consecuencia, **una cookie cerrada explícitamente con `DELETE /v1/admin/session` podría seguir siendo aceptada si se reenvía tras un reinicio del proceso, pero únicamente durante la ventana restante de su TTL de 30 minutos**.
- Para un panel administrativo interno de bajo volumen y un despliegue single-instance, este riesgo residual se considera aceptable.
- Si se requiere revocación inmediata e irreversible ante sospecha de compromiso, rotar `ADMIN_API_KEY` (ver [docs/ops/admin-key-rotation.md](../ops/admin-key-rotation.md)) invalida todas las cookies activas al instante.

## Disparador de migración (cuándo cambiar esta decisión)

Esta decisión **deja de ser válida** y se convierte en **bloqueante** si ocurre cualquiera de los siguientes escenarios:

1. Se habilita auto-scaling o despliegue **multi-réplica (>1 instancia)** en Render u otro proveedor (una cookie revocada o una IP bloqueada en la réplica A seguiría pasando en la réplica B).
2. Requisitos regulatorios o de auditoría exigen revocación persistente ante reinicios.

**Plan de migración cuando se dispare:** crear tabla PostgreSQL (`admin_revoked_sessions(jti PRIMARY KEY, exp_at TIMESTAMPTZ)` + `admin_auth_lockouts(ip PRIMARY KEY, failures INT, reset_at TIMESTAMPTZ)`) o mover ambos stores a Redis compartido, cubierto con tests de persistencia entre dos instancias de `buildApp`.
