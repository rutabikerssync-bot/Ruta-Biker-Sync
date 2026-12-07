# Runbook de Rotación de `ADMIN_API_KEY` (y claves de sesión)

## 1. Requisitos de `ADMIN_API_KEY` en producción

En producción (`NODE_ENV=production`), el backend valida `ADMIN_API_KEY` al arrancar (`validateProductionAdminKeyConfig` en `backend/src/lib/auth.ts`) y falla cerrado (`FATAL_ADMIN_KEY_CONFIG`) si:

- Falta, está vacía o contiene solo espacios.
- Tiene menos de **32 caracteres**.
- Coincide con un placeholder conocido (`admin`, `changeme`, `test`, `dev`, etc.) o contiene prefijos de desarrollo/test del repo (`rbs-dev`, `rbs_dev`, `rbs-admin-secret`, `reemplaza_esto`, `test-admin-key`).
- Reutiliza un secreto presente en `AUTH_TOKEN_KEYS_JSON`.

## 2. Procedimiento de rotación de `ADMIN_API_KEY`

1. **Generar una clave aleatoria fuerte localmente** (43 caracteres base64url; nunca pegarla en chat ni commitearla):
   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   ```
2. **Actualizar en Render:** `Dashboard → ruta-biker-sync → Environment → ADMIN_API_KEY` y guardar cambios (dispara redeploy automático en ~1–2 min).
   - **No hay que editar ningún archivo en el repositorio ni en Android.**
3. **Actualizar integraciones externas (si aplica):**
   - Gestor de contraseñas del equipo (para el inicio de sesión en `/soportAdminrbs`).
   - *(El monitoreo externo de `/v1/ops/health` o `/v1/ops/metrics` usa `OPS_READONLY_TOKEN` independiente y no se ve afectado por la rotación de `ADMIN_API_KEY`; ver [monitoring.md](./monitoring.md)).*
4. **Efectos colaterales esperados:**
   - La clave HMAC de las cookies `rbs_admin_session` deriva directamente de `ADMIN_API_KEY` (`deriveAdminSessionSecret`). Al rotarla, **todas las sesiones activas en `/soportAdminrbs` se invalidan al instante** (TTL máximo 30 min).
5. **Verificación post-rotación:**
   - Confirmar en logs de Render que el servicio arranca sin `FATAL_ADMIN_KEY_CONFIG` y `GET /health` responde `200`.
   - Abrir `/soportAdminrbs`, iniciar sesión con la nueva clave y verificar carga de métricas reales.

## 3. Nota sobre rotación de `AUTH_TOKEN_KEYS_JSON` y `AUTH_TOKEN_SECRET`

Estas variables firman los tokens de sesión de pilotos (app Android) y manifiestos de comunidad — son **independientes** de `ADMIN_API_KEY`:

- Formato requerido en producción: `AUTH_TOKEN_ACTIVE_KID=k1` y `AUTH_TOKEN_KEYS_JSON={"k1":"<secreto_aleatorio_>=32_chars>"}` (validado al arrancar por `validateProductionAuthConfig`).
- **Efecto colateral:** rotar `AUTH_TOKEN_KEYS_JSON` retirando el `kid` anterior invalida todas las sesiones activas de la app Android (logout forzado; los pilotos deben iniciar sesión de nuevo).
- **Verificación obligatoria tras rotarlas:** en un dispositivo Android real, ejecutar **Cerrar sesión (Logout) → Iniciar sesión (Login)** y abrir **Mi Club / Garaje / Perfil** para confirmar que la app obtiene un token nuevo (`200`) y carga datos frescos del servidor sin `401`/`500`.
