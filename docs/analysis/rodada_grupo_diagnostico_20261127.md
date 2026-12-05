# Diagnóstico: Peers no se ven en Rodada de Grupo (2026-11-27)

## 1. ¿El backend responde el manifiesto de grupo?
- **Salud general (`GET https://ruta-biker-sync.onrender.com/health`):** `200 OK` → `{"status":"ok","db":"ok"}`.
- **Estado Git:** `## main...origin/main [ahead 5]` (5 commits locales pendientes de `git push origin main`).
- **Endpoint de manifiesto (`GET /v1/rides/48be967a-0250-4504-86bb-5469e88aa65d/manifest`):**
  - **TECNO (`x-user-id: eed6e317-5488-459c-80fa-e2e284afeac2`):** **`404 Not Found`** → `{"error":"RIDE_NOT_FOUND"}`.
  - **Redmi (`x-user-id: 2883cb4b-d0b2-41f3-933c-9f626b576f2d`):** **`404 Not Found`** → `{"error":"RIDE_NOT_FOUND"}`.
- **Causa raíz en el backend (`backend/src/app.ts:5217-5229`):**
  - Al publicar una rodada desde la app (`POST /v1/groups/:id/routes`), el registro se crea en la tabla **`club_routes`** (`id = 48be967a-0250-4504-86bb-5469e88aa65d`), con sus asistencias en **`club_route_rsvps`**.
  - Sin embargo, `handleIssueRideManifest` (`GET /v1/rides/:id/manifest`) consulta exclusivamente `FROM rides WHERE id = $1` y `FROM ride_participants WHERE ride_id = $1`.
  - La app Android nunca crea filas en `rides` para las rutas de `club_routes`, por lo que `GET /v1/rides/<clubRouteId>/manifest` siempre devuelve **`404 RIDE_NOT_FOUND`**.

## 2. ¿Ambos equipos están en la misma rodada, club y visibilidad?
**Sí.** Verificado en `shared_prefs/rbs_auth_prefs.xml` y en Render (`/v1/groups` y `/v1/routes/48be967a-0250-4504-86bb-5469e88aa65d/roster`):

| Equipo | `user_id` | Email / Rol | `profile_visibility` | `groupId` | `routeId` / Roster |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TECNO (`098813734B105395`)** | `eed6e317-5488-459c-80fa-e2e284afeac2` | `omartinezpaz@gmail.com` (`LEADER` / Presidente) | `PUBLIC` | `e925d836-2283-4815-8199-372c51cf30f9` (*Ruta Bikers*) | `48be967a-0250-4504-86bb-5469e88aa65d` (`status: confirmed`, `onSiteAt: 2026-11-27T19:48:39.294Z`) |
| **Redmi (`b2c398bb`)** | `2883cb4b-d0b2-41f3-933c-9f626b576f2d` | `ozmartinezpaz@gmail.com` (`MEMBER` / prospect) | `PUBLIC` | `e925d836-2283-4815-8199-372c51cf30f9` (*Ruta Bikers*) | `48be967a-0250-4504-86bb-5469e88aa65d` (`status: confirmed`, `onSiteAt: 2026-11-27T19:48:40.465Z`) |

- La rodada `48be967a-0250-4504-86bb-5469e88aa65d` (*"Rodada Oficial: Los Teques ➔ E/S Panamericana Km 24"*) tiene `status: "published"` y `outbound_started_at: "2026-11-27T19:48:45.652Z"`.

## 3. ¿`RideService` arranca la malla? ¿GATT se conecta? ¿Llegan heartbeats?
- **`RideService` en foreground (`dumpsys activity services com.rutabikersync.app`):** **No está activo** en ninguno de los dos teléfonos (`rbs_active_ride_state_prefs.xml` vacío `<map />` en ambos).
- **Manifiesto resuelto:** **No.** Ambos fallan cerrado al recibir `404 RIDE_NOT_FOUND`.
- **Logcat TECNO:**
  - `11-27 15:48:44.508 27602 27602 W RideService: RideLifecycleEventTx encolado hasta engine-ready: event=START_OUTBOUND`
  - `11-27 15:48:45.134 27602 27602 E LiveMapScreen: Malla BLE no iniciada: manifiesto firmado no disponible`
- **Logcat Redmi:**
  - `11-27 15:47:23.372  8777  8777 E LiveMapScreen: Malla BLE no iniciada: manifiesto firmado no disponible`
  - `11-27 15:48:51.050  8777  8777 E LiveMapScreen: Malla BLE no iniciada: manifiesto firmado no disponible`
- **GATT / Heartbeats (`GattHeartbeat`, `HeartbeatRx`):** **0 eventos** en ambos equipos porque la malla BLE nunca se inicializó.

## 4. Recomendación de qué corregir
1. **Emitir manifiesto también para `club_routes`:**
   - Agregar columna `manifest_ride_secret_key_hex TEXT` a `club_routes` (generada con `randomBytes(32).toString('hex')` al crear la ruta en `POST /v1/groups/:id/routes`), y en `handleIssueRideManifest` (`GET /v1/rides/:id/manifest`), si no existe fila en `rides`, resolver desde `club_routes` + `club_route_rsvps` + `group_leaders` + `memberships` (incluyendo los usuarios del roster confirmado/en_route/líderes y `sos_public_keys`), o bien crear el endpoint paralelo `GET /v1/routes/:id/manifest`.
2. **Publicar cambios a Render:**
   - Una vez aplicado el fix de backend (y teniendo también los 5 commits locales ya listos), ejecutar `git push origin main` para que Render despliegue tanto `GET /v1/community/manifest` (Ruta Libre) como el manifiesto de `club_routes` (Rodada de Grupo).
