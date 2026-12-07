# Configuración remota y actualizaciones de la app Android

La app instalada por APK (sideload) puede refrescar **configuración** y recibir un **aviso de nueva versión** sin volver a compilar. El código nativo nunca se actualiza “silenciosamente”: el usuario ve el diálogo y confirma la instalación.

## Contrato público

| Endpoint | Autenticación | Respuesta |
|---|---|---|
| `GET /v1/app/config` | Ninguna | `{ configVersion, values: { maintenanceBanner: { enabled, title, message } } }` |
| `GET /v1/app/update` | Ninguna | `{ available, versionCode, versionName, apkUrl, sha256, releaseNotes, mandatory }` |
| `GET /v1/app/version` | Ninguna | Contrato histórico intacto (`minVersion`, `latestVersionCode`, `forceUpdate`, `updateUrl`, `releaseNotes`) **más** `configVersion` y `update`. |

Todos responden `Cache-Control: no-store` para que un cambio se propague en el siguiente refresco.

`sha256` se calcula en el backend leyendo el APK real; no se escribe a mano. Si no hay APK, `available: false` y `sha256: ""`: el cliente no descarga ni muestra diálogo.

## Dónde vive el APK

Render está en **plan gratuito**: no admite Persistent Disk ni Shell/SSH, y el filesystem se pierde en cada redeploy. Por eso el APK se **versiona en el repo** y Render lo sirve desde el checkout (`public/` → `dist/public/` en `npm run build`).

El límite de GitHub es 100 MB por archivo. El release de Android configura `packaging.jniLibs.useLegacyPackaging = true`, que comprime las `.so` (~40 MB de ahorro) sin quitar ningún ABI (`arm64-v8a`, `armeabi-v7a`, `x86`, `x86_64`). El APK publicado queda en ~62 MiB. Si se desactiva esa opción, el APK supera el límite y el push falla.

### Huella de logo en la creación de clubes

La pantalla de creación todavía no permite elegir logo, así que los APK ≤ 0.2.0 envían la huella placeholder `123456789abcdef0` para todos los clubes. El backend **ignora esa huella** en la unicidad R5.2 (no representa ninguna imagen); si participara, el segundo club de un país chocaría siempre con el primero (distancia Hamming 0) y la creación se revertiría con `409`. A partir de 0.2.1 el cliente genera una huella aleatoria por club y muestra el motivo real del `409`.

## Publicar un cambio de configuración

1. Editar `backend/public/app-config.json` e incrementar `configVersion`.
2. Hacer redeploy (Render sirve `public/` desde el build).
3. Avisar a los dispositivos:

```bash
# 1. Iniciar sesión admin (guarda cookie HttpOnly + obtiene csrfToken) y disparar broadcast:
curl.exe -c cookies.txt -X POST -H "Content-Type: application/json" `
  -d "{\"apiKey\":\"$env:ADMIN_API_KEY\"}" https://ruta-biker-sync.onrender.com/v1/admin/session
curl.exe -b cookies.txt -X POST -H "x-csrf-token: <csrfToken>" `
  -H "Content-Type: application/json" `
  -d '{"type":"config_updated","title":"Aviso","message":"Mantenimiento programado"}' `
  https://ruta-biker-sync.onrender.com/v1/ops/app/notify
```

El banner de mantenimiento es informativo y no bloquea el uso de la app.

## Publicar una nueva versión (APK)

1. Compilar el release firmado con el **mismo certificado** que la app instalada, con `RBS_PROD_URL=https://ruta-biker-sync.onrender.com` y sin quitar `useLegacyPackaging` (si no, el APK no cabe en GitHub).
2. Copiarlo a `backend/public/downloads/ruta-biker-sync.apk` (ruta permitida explícitamente en `.gitignore`; el resto de APK siguen ignorados).
3. Actualizar `backend/public/app-release.json`: `versionCode` debe ser mayor que el de la versión instalada; completar `versionName` y `releaseNotes`; `mandatory` sólo si la versión anterior deja de ser segura.
4. Commitear los tres archivos y hacer push. Render redespliega automáticamente; el backend calcula el SHA-256 del archivo en cada arranque.
5. Verificar `GET /v1/app/update` y avisar:

```bash
# 1. Iniciar sesión admin (guarda cookie HttpOnly + obtiene csrfToken) y disparar broadcast:
curl.exe -c cookies.txt -X POST -H "Content-Type: application/json" `
  -d "{\"apiKey\":\"$env:ADMIN_API_KEY\"}" https://ruta-biker-sync.onrender.com/v1/admin/session
curl.exe -b cookies.txt -X POST -H "x-csrf-token: <csrfToken>" `
  -H "Content-Type: application/json" `
  -d '{"type":"app_update","title":"Nueva versión","message":"Ya disponible"}' `
  https://ruta-biker-sync.onrender.com/v1/ops/app/notify
```

La app valida SHA-256 **y** que el certificado del APK coincida con el de la app instalada antes de abrir el instalador. En sideload, Android seguirá pidiendo autorizar “instalar apps desconocidas” la primera vez; eso no se puede eliminar.

## Avisos push

- `POST /v1/ops/app/notify` reutiliza `FcmService` y envía a todos los tokens con consentimiento de notificaciones (`consents.kind = 'notifications'`).
- Tipos FCM: `config_updated` y `app_update`, ambos en el canal `direct_message_channel`.
- Un usuario **no** puede enviar estos tipos desde `/v1/notifications/send`: responden `403 ADMIN_ONLY_NOTIFICATION_TYPE`.
- Si `GOOGLE_APPLICATION_CREDENTIALS` no está configurado en Render, `FcmService` queda en modo stub: el endpoint responde éxito simulado (`live: false`) y el aviso push no llega. El polling al abrir la app sigue funcionando.

## Exclusión de índices

`robots.txt` excluye `/app-config.json`, `/app-release.json` y `/downloads/`. Los APK no deben indexarse.
