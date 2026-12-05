# Auditoría completa — Ruta Biker Sync

**Fecha:** 2026-11-25
**Alcance:** repositorio `D:\Ruta-Biker-Sync` (Android + backend Fastify + panel), estado del APK instalado en TECNO y REDMI, y evidencia de la rodada real `43a2efba-8f15-46d7-9d88-4eb85655015d`.
**Modo:** solo lectura. No se modificó código, no se hizo commit ni push.
**Autor:** agente OpenCode (auditoría), a petición del propietario.

---

## 1. Resumen ejecutivo

1. **Las dos suites están verdes**: Android `668/668` tests (119 archivos, 0 fallos, 0 *skipped*, 1 m 48 s) y backend `176/176` (26 archivos, 183,8 s) contra PostgreSQL `rbs_test` en `:5433`. `tsc --noEmit` sin errores.
2. **El regreso sin peers no fue un fallo de GATT ni de proximidad.** La causa raíz es una cadena de tres hechos: el host (WSL/Windows) **dejó de existir entre 20:39:52 y 22:02:57** (83 min, con marcadores de *boot* de la VM en el journal); la app **no puede resolver el manifiesto firmado sin red** porque su caché es solo en RAM; y **el APK se reinstaló ~12 veces** entre 19:17 y 22:04, lo que borró los datos (`installer_clear_app_data_caller`) y dejó `rbs_active_ride_state_prefs.xml` en `<map />`, sin sesión que restaurar.
3. **Consecuencia medida:** TECNO estuvo **54 minutos sin `RideService`** (20:49:45 → 21:43:39). A las 22:04 `dumpsys activity services com.rutabikersync.app` devolvía `(nothing)` en ambos equipos.
4. **Hallazgo P0 de seguridad:** la compuerta de pertenencia al convoy es **fail-open**. `MeshRelayEngine:1619` solo filtra si `rideAuthorization != null`, y esa autorización se toma de una caché en memoria (`RideManifestKeyProvider.cached`) que queda vacía tras cada muerte de proceso. Además, la ruta de restauración `START_STICKY` **nunca vuelve a resolver el manifiesto**.
5. **Hallazgo P1 de rendimiento:** `Phase1ViewModel` mantiene un bucle infinito con `delay(1500)` que llama `syncClubsAndInvitations()` + `refreshRsvpPendingCount()`. El journal lo confirma: **9.071 `GET /v1/groups` en la hora 20** (pico de **76/min**), y **cero** peticiones a `/v1/rides`. Eso es ~40 req/min por dispositivo, sin backoff, con la app abierta.
6. **El chat híbrido no existe en Android.** `TacticalChatStore` es puramente local; el backend sí tiene `POST /v1/notifications/send` con tipo `TACTICAL_CHAT`, pero **ningún punto del código Android lo invoca**. Fix marcado `NO ENCONTRADO` en el cliente.
7. **Deuda de seguridad concreta:** `DEFAULT_ADMIN_KEY = 'rbs-dev-admin-secret-key-2026'` está versionada en 7 archivos (backend y panel) y `verifyAdminAccess` cae a ella si `ADMIN_API_KEY` no está definida.
8. **Regresión de limpieza:** el commit `0f0325b` eliminó las funciones de cámara, pero dejó huérfanos `CameraModeManager.kt` y `CameraModeManagerTest.kt` (untracked, compilan y suman al conteo de tests → **cobertura falsa**).
9. **El APK instalado ahora** es `A5BBF3314702EFA60FE422B294B664B62D89093805C167EDEC34140BAD85F0D0` (113.695.250 bytes) en **ambos** equipos, instalado a las 22:04:19/22:04:25. **No coincide con ninguna APK documentada** en `HISTORY_NOTE.md` (`DF173699…`, `5375C30A…`, `C4E11DA2…`). Sí contiene las marcas de los fixes (`CCCD_WRITTEN`, `START_STICKY intent==null`, `ViewportEdgeMarker`, `RideServiceStateStore`).
10. **Observabilidad insuficiente:** solo 10 tags de log en todo el código y el buffer `main` no conservó **ni una línea** de la app durante la rodada. Sin logcat de la app no se puede diagnosticar GATT en campo; la evidencia disponible es solo de `events`/`system`.

---

## 2. Alcance, método y limitaciones

### 2.1 Qué se auditó

| Área | Qué se revisó |
|---|---|
| Android | 25 commits por delante de `origin/main`, malla BLE/GATT, `RideService`, cripto, mapa, PTT, RSVP, chat táctico |
| Backend | `app.ts` (7.000+ líneas), `lib/admin.ts`, `lib/fcm.ts`, rate limit, ACL, idempotencia |
| Panel | claves de admin embebidas, `.gitignore` |
| Tests | suites completas ejecutadas, cobertura por fix |
| Documentación | `AGENTS.md`, `HISTORY_NOTE.md`, `CHECKLIST.md`, `MEMORY.md`, 29 `.md` |
| Hardware | APK instalado, hashes, reinstalaciones, `RideService`, prefs, Room, geo cache |
| Evidencia de campo | logcat `main/system/events/crash`, journal del backend |

### 2.2 Limitaciones declaradas

- **No hay logcat de la app de la rodada.** Los buffers `main` rotaron: TECNO 0 líneas de la app; REDMI 34 líneas de sistema. La causa GATT exacta del regreso es **NO ENCONTRADA** y no se puede inventar.
- **No se puede atribuir** con certeza quién lanzó las 12 reinstalaciones. La evidencia dice `caller=com.android.shell`, uid 1000 (`Start proc … caller=com.android.shell`). La inferencia razonable es un bucle `adb install` de una sesión externa; **no es un hecho probado**.
- **FCM en vivo no verificado**: el backend corre en `FcmService Stub/Test` (`GOOGLE_APPLICATION_CREDENTIALS` no definida).
- **No se ejecutó `lint` de Android** (coste alto, no bloqueante para esta auditoría).
- Los tests Android son JVM con backends falsos; **nada de esto sustituye una prueba en hardware**.

---

## 3. Estado del repositorio

| Métrica | Valor |
|---|---|
| Rama | `main` |
| HEAD | `68b7df2` — *docs: record VaultBiometricGate hero image in HISTORY_NOTE* |
| Respecto a `origin/main` | **25 commits por delante**, 0 detrás |
| Cambios sin confirmar (tracked) | 10 archivos (`admin-dashboard/js/{admin,api}.js`, `backend/public/js/{admin,api}.js`, `backend/src/app.ts`, `backend/src/index.ts`, `backend/src/lib/admin.ts`, `backend/test/health.test.ts`, `BleAdvTransport.kt`, `MainAppScaffold.kt`) |
| Staged | 0 |
| Untracked | **229** archivos |
| Untracked por carpeta | `docs/evidence/ble_rx_diagnostic_20261124` (122), `field_movement_20261122_v2` (41), `field_return_20261125` (22), `ux_revamp_20261122` (10), `pasoa_visual_20261122` (7), `field_movement_20261122` (7), `fix_timeout_20261121` (7), `prueba_d_movimiento_20261124` (6), `android-src` (3), resto (4) |

> Riesgo: 229 archivos sin versionar, de los cuales **3 son código fuente Android** (`CameraModeManager.kt`, `CameraModeManagerTest.kt`, `BleAdvTransportWatchdogTest.kt`). Una limpieza agresiva del árbol borraría código y tests.

---

## 4. Inventario de commits por área (25 por delante de `origin/main`)

| Commit | Área | Asunto |
|---|---|---|
| `0c9e25a` | android-main, android-test, docs | Migrate ride heartbeats to dedicated GATT channel (Option B) |
| `276bc85` | android-main, android-test | fix(gatt): multi-peer `BluetoothGatt`, CCCD ready gate, service discovery directo, fallback de advertising |
| `f678e18` | android-main, android-test | fix(service): restaurar sesión persistida en `START_STICKY` con intent nulo |
| `fa2b78b` | android-main, android-test | feat(livemap): marcadores direccionales en el borde del viewport |
| `312f168` | docs | Registrar fixes GATT, `START_STICKY` y edge markers |
| `0f0325b` | android-main, docs | refactor(ui): eliminar «Vista general» y «Modo limpio», unificar PTT con `startCabinaPtt` |
| `af600fa` | android-main, android-test | fix(ptt): deshabilitar PTT sin rodada activa |
| `67d7976` | android-main, android-test | fix(ui): chip «Eres Líder» con moto y Norte fijo por defecto |
| `e815805` | docs | Registrar compuerta PTT, chip y Norte fijo |
| `10b667a` | android-main, docs | fix(ui): quitar botón extra «Norte fijo», bearing 180f, separar HUD |
| `57676fe` | docs | Registrar verificación de campo de `RideService`, GATT y PTT |
| `8d5f017` | android-main | style(livemap): tarjeta de peer y transparencia de overlays |
| `0a9ec01` | docs | Registrar formato de tarjeta y transparencia |
| `9eeaf7a` | android-main, android-test | fix(livemap): «Eres Líder» vs «Rutero» desde el manifiesto firmado |
| `668ce39` | docs | Registrar resolución Líder/Rutero |
| `7e03e5a` | android-main, android-test | style(livemap): `RouteStrokeStyle` unificado a `#2563EB` |
| `3b0d039` | android-main | style(routes): transparencia de tarjeta, etiquetas de alto contraste |
| `6242639` | docs | Registrar `RouteStrokeStyle` y estilos |
| `abcb944` | android-main | feat(livemap): recolorear progresivamente la ruta recorrida conservando el retorno |
| `54becf4` | android-main, android-test | fix(routes): estado `ARRIVED` para cortar el recálculo cerca del destino |
| `60a2cf5` | docs | Registrar coloreado progresivo y bloqueo `ARRIVED` |
| `62a175a` | android-main | style(livemap): transparencia uniforme en banners, tarjeta de malla y diálogo de señales |
| `8e46c7c` | docs | Registrar transparencia uniforme |
| `fa30b44` | android-main | feat(vault): tarjeta con imagen hero en `VaultBiometricGate` |
| `68b7df2` | docs | Registrar imagen hero de la bóveda |

**Distribución:** 12 commits de `android-main`, 9 de `android-test` (siempre acompañando), 12 de `docs`, 0 de backend/panel. El backend **no recibió cambios en este bloque**: toda la deuda del backend es anterior.

**Patrón sano:** casi todos los `fix`/`feat` con lógica llevan test en el mismo commit. Excepciones: `abcb944` (coloreado progresivo, sin test), `8d5f017`, `3b0d039`, `62a175a` (estilos, aceptable), `fa30b44` (vault, sin test).

---

## 5. Tabla de fixes: estado real y cobertura

Leyenda de estado: **IMPLEMENTADO** (código presente y coherente) · **PARCIAL** (presente con un hueco funcional o de seguridad) · **NO ENCONTRADO** (no hay código) · **NO VERIFICADO** (no se pudo comprobar en hardware/servicio real).

| # | Fix / funcionalidad | Archivo(s) | Estado | Test | Observación |
|---|---|---|---|---|---|
| 1 | Multi-peer GATT (2 peers simultáneos) | `core/transport/GattHeartbeatClient.kt` (`ConcurrentHashMap`, `connectedAddresses`) | IMPLEMENTADO | `GattHeartbeatClientTest` → «cliente se conecta a 2 peers simultáneamente…» | Verificado también en el dex del APK instalado (`CCCD_WRITTEN`) |
| 2 | Compuerta CCCD antes de escribir | `GattHeartbeatClient.kt:190` (`readyToWrite` tras `onDescriptorWrite`) | IMPLEMENTADO | `GattHeartbeatClientTest` → «writeHeartbeat espera a que onDescriptorWrite complete» | — |
| 3 | `discoverServices` directo, `autoConnect=false`, `TRANSPORT_LE` | `GattHeartbeatClient.kt` | IMPLEMENTADO | `GattHeartbeatClientTest` → «conectado negocia MTU y descubre servicios inmediatamente», «si onMtuChanged no llega…» | — |
| 4 | `START_STICKY` + restauración de sesión | `RideService.kt:1781-1907`, `RideServiceStateStore.kt` | IMPLEMENTADO | `RideServiceStickyRecoveryTest` (4 casos, incluido «startForeground antes de reconstruir») | **En campo no sirvió**: prefs `<map />` por las reinstalaciones |
| 5 | Marcadores de borde de viewport | `ViewportEdgeMarker.kt`, `LiveMapScreen.kt:2778` | IMPLEMENTADO | `ViewportEdgeMarkerTest`, `RiderViewportLayoutTest` | — |
| 6 | «Eres Líder» vs «Rutero» desde manifiesto | `LiveMapViewModel` + manifiesto firmado (`9eeaf7a`) | IMPLEMENTADO | Test en `android-test` del mismo commit | — |
| 7 | PTT deshabilitado sin rodada | `NavigationCameraControls` / cabina (`af600fa`) | IMPLEMENTADO | Test en `android-test` | — |
| 8 | Norte fijo por defecto / bearing 180f | `67d7976`, `10b667a` | IMPLEMENTADO | Test en `android-test` | — |
| 9 | `ARRIVED` corta el recálculo | `54becf4` | IMPLEMENTADO | Test en `android-test` | — |
| 10 | Coloreado progresivo de ruta | `abcb944` | IMPLEMENTADO | **Sin test** | Commit solo `android-main` |
| 11 | AEAD ChaCha20-Poly1305 (voz, texto, PTT, tramas sensibles) | `VoiceCrypto.kt`, `TextMessageCrypto.kt`, `PttAudioEngine.kt`, `SensitiveFrameEnvelope.kt` | IMPLEMENTADO | `VoiceCryptoTest`, `TextMessageMeshTest`, `P0SecurityChecksTest`, `SensitiveFrameEnvelopeTest` | — |
| 12 | `ReplayGuard` LRU anti-nonce | `SensitiveFrameEnvelope.kt:114` | IMPLEMENTADO | `SensitiveFrameEnvelopeTest`, `P0SecurityChecksTest` («nonce repetido se descarta…») | — |
| 13 | Autorización de malla por manifiesto | `RideMeshAuthorization.kt`, `RideService.kt:328`, `MeshRelayEngine.kt:1619` | **PARCIAL** | `P0SecurityChecksTest` (H1/H3) | **Fail-open** si no hay manifiesto en caché; la restauración no re-resuelve |
| 14 | ACL de club en `POST /v1/notifications/send` | `backend/src/app.ts:3460-3490` | IMPLEMENTADO | `phase7_fcm_notifications.test.ts` | Emisor y **todos** los destinatarios deben ser miembros |
| 15 | Idempotencia de notificaciones | `app.ts:3447-3458` + `notification_send_receipts` | IMPLEMENTADO | `phase7_fcm_notifications.test.ts` | — |
| 16 | Rate limit de auth e invitaciones | `app.ts:440-500` | IMPLEMENTADO | No localizado test específico → **PENDIENTE** | 10/h auth, 5/h invitaciones |
| 17 | Fix A: retención de última posición válida | `MeshRelayEngine.kt:1964`, `LiveMapViewModel.kt:509`, `RiderMarker.kt:440` | IMPLEMENTADO | `RideTelemetryFreshnessTest`, `LiveMapViewModelTest` | — |
| 18 | `PeerGracePolicy` / `PeerGapTimeoutPolicy` (percentil 95) | `core/mesh` | IMPLEMENTADO | `PeerGapTimeoutPolicyTest` | — |
| 19 | `RideLifecycleOutbox` (eventos de ciclo persistentes) | `RideLifecycleOutbox*` | IMPLEMENTADO | `RideLifecycleCommunicationsRegressionTest` | En campo `ride_lifecycle_outbox = 0` en ambos |
| 20 | `NonReplayingEventBus` (`replay = 0`) | `NonReplayingEventBus.kt` | IMPLEMENTADO | `NonReplayingEventBusTest` | — |
| 21 | `SosToneHub` centralizado | `App.kt` | IMPLEMENTADO | `BleMeshSosBridgeTest` (indirecto) | — |
| 22 | Chat híbrido (malla + FCM) | `TacticalChatStore.kt` solo local; backend `TACTICAL_CHAT` | **NO ENCONTRADO** en Android | 0 tests | El cliente **nunca** llama `/v1/notifications/send` |
| 23 | Rotación de clave de firma (`kid` coexistente) | `backend/src/lib/credentials.ts:108` (`rotateKey`), `AndroidCredentialKeyring` | IMPLEMENTADO | `kid` aparece en 20 archivos de test | — |
| 24 | Fase 5 RSVP con outbox | `RsvpOutboxSyncEngine.kt`, `ClubRoutesRepository.kt` | IMPLEMENTADO | `ClubRsvpUiTest` | En campo quedó `rsvp_outbox = 1` pendiente en TECNO |
| 25 | Clave de rodada no fija en release | `build.gradle.kts:288-302` (check de Gradle) | IMPLEMENTADO | Verificación de build (`standardRelease` exige `false`) | `CHECKLIST.md` aún lo lista como bloqueante pendiente |

---

## 6. Causa raíz del «regreso sin peers»

### 6.1 Línea de tiempo (evidencia, no inferencia)

| Hora | Hecho | Fuente |
|---|---|---|
| 19:17 → 22:04 | ~12 reinstalaciones del APK, siempre TECNO y luego REDMI | `installer_clear_app_data_caller`, `installPackageLI` |
| 20:33:58 | TECNO: `am_kill [0,13088,…,900,remove task]` | `events` TECNO |
| 20:36:26 | TECNO: `am_create_service .RideService` | `events` TECNO |
| 20:39:52 | **Última petición HTTP registrada en el backend** | journal `rbs-backend` |
| 20:39:52 → 22:02:57 | **Journal sin una sola línea con timestamp**; en medio, marcadores `-- Boot … --` de la VM | journal |
| 20:49:45 → 21:43:39 | **54 min sin `RideService` en TECNO** | `events` TECNO |
| 20:49:52.083 | REDMI: `am_foreground_service_stop … RideService … STOP_SERVICE`, 2 ms antes de la muerte del proceso | `events` REDMI |
| 21:43:39 / 21:51:46 / 21:55:14 | TECNO recrea `RideService` (sin backend al que pedir el manifiesto) | `events` TECNO |
| 22:02:57 | Backend vuelve a arrancar (primer `Started rbs-backend.service` tras el hueco) | journal |
| 22:04 | Ambos equipos: `dumpsys activity services com.rutabikersync.app` → `(nothing)` | `adb` |

### 6.2 Cadena causal

```
Host suspendido (~20:40)  ──►  backend inalcanzable 83 min
                                   │
Reinstalaciones (~12)  ──►  datos borrados, prefs <map />
                                   │
                                   ▼
        RideService muere y no puede volver a arrancar la malla
        (RideManifestKeyProvider.resolve() exige HTTP y su caché es RAM)
                                   │
                                   ▼
                    Regreso sin peers en el mapa
```

**Por qué el mapa se quedó vacío y no se recuperó:** cada `RideService` nuevo necesita `RideManifestKeyProvider.resolve()` → `apiClient.fetchRideManifest()` → HTTP. Sin backend, devuelve `null` y la malla no arranca. Es exactamente el mismo síntoma que `HISTORY_NOTE.md` ya documentó el 25-nov («Malla BLE no iniciada: manifiesto firmado no disponible» con PostgreSQL/Fastify apagados).

**Agravante:** la ruta de restauración (`launchRestoredRideSession`) arranca con la `rideSecretKey` persistida **sin volver a resolver el manifiesto**, así que aunque hubiera arrancado, `rideAuthorization` habría quedado `null` (fail-open) y `sosPublicKeyResolver` `null` (SOS/ACK descartados).

### 6.3 Lo que NO fue

| Hipótesis | Veredicto | Evidencia |
|---|---|---|
| Peers demasiado lejos | **Descartada** | `rbs_geo_cache.xml`: TECNO 10.349116/-67.035126, REDMI 10.34915/-67.03512 → ~4 m |
| Fallo de la compuerta GATT multi-peer | **No demostrable** | No hay logcat de la app; el APK contiene el fix |
| Crash de la app | **Descartada** | Buffer `crash` = 0 líneas en ambos; sin `FATAL EXCEPTION` ni `ANR in` |
| Corte de red móvil | **No verificable** | No hay evidencia; el journal no registra ni un intento |

---

## 7. Regresiones y riesgos funcionales

| # | Regresión / riesgo | Evidencia | Severidad |
|---|---|---|---|
| R1 | **Sin red no hay malla**: el manifiesto no se cachea en disco | `RideManifestKeyProvider.cache` es `mutableMapOf`; `resolve()` devuelve `null` si falla el fetch | **P0** |
| R2 | **Restauración sin autorización**: `START_STICKY` no re-resuelve el manifiesto | `RideService.kt:1939-1980`; `cached()` vacío tras muerte de proceso | **P0** |
| R3 | **Fail-open del roster**: `if (authorization != null && …)` | `MeshRelayEngine.kt:1619` | **P0** |
| R4 | **Polling agresivo 1,5 s** sin backoff ni pausa en background | `Phase1ViewModel.kt:353-363`; 9.071 `GET /v1/groups` en la hora 20 (76/min) | **P1** |
| R5 | **Spam de notificaciones de malla**: 116 (TECNO) / 117 (REDMI) en 13 min, canal `rbs_active_ride_mesh_channel` id 3201 | `events` | **P1** |
| R6 | **Código y test huérfanos** de cámara tras `0f0325b` | `CameraModeManager.kt` + `CameraModeManagerTest.kt` untracked | **P2** |
| R7 | **`LiveMapScreen.kt` ~2.800 líneas** y `Phase1Screens.kt` 4.171 líneas | advertencia ART / mantenibilidad | **P2** |
| R8 | **`CHECKLIST.md` desactualizado**: marca como pendiente lo ya hecho (cifrado de malla, rotación, clave de rodada) | `docs/CHECKLIST.md` v1.2 (2026-10-23) | **P2** |
| R9 | **Sin `RideService` al terminar la rodada** en ambos equipos | `dumpsys` 22:04 | **P1** |
| R10 | **`rsvp_outbox = 1` sin sincronizar** en TECNO | Room `ruta_biker_sync.db` | **P2** |

---

## 8. Fixes sin cobertura (entregable solicitado)

| Fix | Archivo | Por qué no tiene cobertura |
|---|---|---|
| Coloreado progresivo de ruta recorrida | `abcb944` (livemap) | Commit sin carpeta `android-test`; ningún test menciona el recálculo progresivo |
| Chat híbrido malla→FCM | `TacticalChatStore.kt` / `app.ts:3550` | El cliente no implementa la ruta HTTP; no hay test de fallback |
| Fail-open del roster cuando no hay manifiesto | `MeshRelayEngine.kt:1619` | `P0SecurityChecksTest` cubre el caso **con** autorización, no el caso `null` |
| Restauración `START_STICKY` sin re-resolver manifiesto | `RideService.kt:1939` | `RideServiceStickyRecoveryTest` prueba el guardado/restaurado, no la ausencia de manifiesto |
| Rate limit de auth/invitaciones | `app.ts:440-500` | No se localizó test que agote el límite |
| Tarjeta hero de la bóveda | `fa30b44` | Cambio visual sin test |
| `publishLocalSosKey` best-effort | `RideManifestKeyProvider.kt:90` | Fallo silencioso (`runCatching`) sin test de regresión |

---

## 9. Tests débiles (entregable solicitado)

| Test | Debilidad |
|---|---|
| `CameraModeManagerTest` | Prueba una clase **huérfana** que ninguna pantalla usa desde `0f0325b`. Suma 1 archivo al conteo verde y da falsa confianza |
| `GattHeartbeatClientTest` / `GattHeartbeatServerTest` | Excelentes en lógica, pero usan `FakeBackend`; no hay test instrumentado ni de hardware. El bug real de campo (peers que desaparecen) no es reproducible aquí |
| `RideServiceStickyRecoveryTest` | Verifica el *store* en memoria, no la integración con `SharedPreferences` real ni el caso «manifiesto no disponible» |
| `P0SecurityChecksTest` | No cubre `rideAuthorization == null` (el hueco fail-open) |
| `PeerGapTimeoutPolicyTest` | Cubre la política pura; no cubre la integración con el scheduler real |
| `LiveMapViewModelTest` (casos Fix A) | Valida la retención de posición, pero no el caso de reconexión tras muerte de proceso |
| Ausencia total | No hay test de `RideManifestKeyProvider.resolve()` sin red, ni de caché persistente |

---

## 10. Deuda técnica

| Métrica | Valor | Comentario |
|---|---|---|
| `TODO/FIXME/HACK/XXX` | **106** | Top: `LiveMapScreen.kt` (9), `GpxManager.kt` (7), `GamificationRepository.kt` (7), `LiveMapViewModel.kt` (6), `RideHistoryScreen.kt` (5), `RoutePolylineMeshRelay.kt` (5) |
| Archivos Kotlin más grandes | `Phase1Screens.kt` 4.171 líneas / 201 KB; `LiveMapScreen.kt` ~2.800 | Violan la regla implícita del proyecto de no engordar pantallas |
| `backend/src/app.ts` | >7.000 líneas, ~90 rutas en un solo archivo | Difícil de auditar y de testear por módulo |
| Duplicación panel/backend | `admin-dashboard/` y `backend/public/` contienen los mismos `admin.html`/`js/*` | Dos copias que ya divergen (ambas modificadas sin confirmar) |
| Artefactos sin versionar | 229 archivos (122 de un solo diagnóstico BLE) | Riesgo de pérdida y de ruido en `git status` |
| Dependencias | `@fastify/*` v10/v12, `fastify` v5, `vitest` v2 | Sin `npm audit` ejecutado en esta auditoría → **PENDIENTE** |
| Logs | Solo 10 tags; `GattHeartbeatClient` usa su propio `log()` con prefijo | Sin logging estructurado ni exportación remota |
| Configuración | `wsl2.autoMemoryReclaim` desconocida en `.wslconfig` | Aviso en cada invocación de WSL |

---

## 11. Seguridad

### 11.1 Hallazgos

| # | Hallazgo | Ubicación | Severidad | Detalle |
|---|---|---|---|---|
| S1 | **Clave de admin por defecto versionada** | `backend/src/lib/admin.ts:8`, `admin-dashboard/index.html:372`, `admin-dashboard/js/api.js:8`, `backend/public/admin.html:372`, `backend/public/admin/index.html:372`, `backend/public/js/api.js:8` | **P0** | `DEFAULT_ADMIN_KEY = 'rbs-dev-admin-secret-key-2026'`; `verifyAdminAccess` la usa si `ADMIN_API_KEY` no está definida. El panel la precarga en el campo de contraseña |
| S2 | **Roster fail-open** | `MeshRelayEngine.kt:1619` | **P0** | Sin `rideAuthorization`, cualquier `shortId` pasa el filtro |
| S3 | **Restauración sin manifiesto** | `RideService.kt:1939` | **P1** | Arranca malla con clave persistida pero sin verificación de roster ni claves SOS |
| S4 | **FCM en modo Stub** | journal del backend | **P1** | `GOOGLE_APPLICATION_CREDENTIALS` no definida; el envío real nunca se probó |
| S5 | **Play Integrity y ofuscación ausentes** | `CHECKLIST.md` | **P1** | Marcados como no hechos |
| S6 | **Chat táctico sin canal cifrado alternativo** | `TacticalChatStore` | **P2** | Solo malla; sin FCM no hay entrega fuera de rango |

### 11.2 Controles que **sí** están bien

- `.gitignore` cubre `*.keystore`, `*.jks`, `keystore.properties`, `google-services.json`, `.env*`, `*.pem`, `signing-keys/`, `service_account.json`. **No hay secretos de firma versionados.**
- `POST /v1/notifications/send`: autenticación + ACL de club para emisor **y** todos los destinatarios + idempotencia por `(sender_user_id, message_id)`.
- Rate limit de autenticación (10/h) e invitaciones (5/h).
- AEAD ChaCha20-Poly1305 con `ReplayGuard` LRU y HMAC de 20 bytes en heartbeats.
- `standardRelease` **falla el build** si `ALLOW_DEFAULT_TEST_RIDE_KEY != false` o `DEV_PANEL_ENABLED != false`.
- SOS firmado con Ed25519 y verificador offline con `kid` coexistente.

---

## 12. Documentación

| Documento | Estado | Observación |
|---|---|---|
| `docs/AGENTS.md` | Vigente | 21 líneas; invariantes claros y respetados en esta auditoría |
| `docs/HISTORY_NOTE.md` | **996 líneas**, 12 entradas del 25-nov | Muy detallado; registra la verificación de campo y el fallo «manifiesto no disponible» |
| `docs/CHECKLIST.md` | **Desactualizado** (v1.2, 2026-10-23) | Marca como pendientes: cifrado de malla, rotación de claves (ya hecha), clave de rodada dinámica (ya bloqueada en release) |
| `docs/MEMORY.md` | Vigente | P1/P2/P6/P7/P9 cerrados; P3/P4/P5 abiertos |
| `docs/analysis/` | Untracked | Análisis previos sin versionar |
| `docs/evidence/` | 9 carpetas untracked | 229 archivos; ninguna entrada en `.gitignore` los cubre |
| `docs/BLE_MESH_ARCHITECTURE_HITO_0.md` | 51 KB | Referencia técnica vigente |

**Faltantes:** no existe `docs/audit/` previo; este informe lo inaugura. No hay documento de *runbook* de campo que explique qué hacer cuando el backend cae a mitad de rodada (precisamente el escenario vivido).

---

## 13. Hardware y estado de dispositivos

| Equipo | Serial | Modelo | APK | Instalado |
|---|---|---|---|---|
| TECNO | `098813734B105395` | KI5k | `A5BBF331…` | 2026-11-25 22:04:19 |
| REDMI | `b2c398bb` | 2312DRA50G | `A5BBF331…` | 2026-11-25 22:04:25 |

- **Mismo APK en ambos** (`sha256sum` verificado en el dispositivo y por `adb pull`): `A5BBF3314702EFA60FE422B294B664B62D89093805C167EDEC34140BAD85F0D0`, 113.695.250 bytes.
- Contiene las marcas de los fixes: `CCCD_WRITTEN`, `START_STICKY intent==null`, `GattHeartbeat`, `Eres Líder`, `Re-centrar`, `ViewportEdgeMarker`, `RideServiceStateStore`.
- **No coincide** con las APK documentadas: `DF173699…` (Fase 1), `5375C30A…` (validación BLE), `C4E11DA2…` (HISTORY_NOTE).
- `rbs_active_ride_state_prefs.xml` = `<map />` en ambos → sin sesión persistida.
- `rbs_geo_cache.xml`: TECNO 10.349116/-67.035126; REDMI 10.34915/-67.03512 → ~4 m de separación al final.
- Room `ruta_biker_sync.db`: 9 tablas, ninguna guarda heartbeats/posiciones; `ride_lifecycle_outbox = 0`; `rsvp_outbox = 1` (TECNO) / `0` (REDMI).
- Buffers `crash` vacíos en ambos; sin ANR.
- Estado de cuenta: `versionName 0.1.0`, `versionCode` no verificado.

---

## 14. Recomendaciones

### P0 — antes de la próxima rodada

1. **Cachear el manifiesto firmado en disco** (`RideManifestKeyProvider`), con validación de firma y caducidad, y usarlo cuando no haya red. Sin esto, cualquier caída del backend deja la malla muerta y sin recuperación.
2. **Cerrar el fail-open del roster**: si `rideAuthorization == null`, el motor debe **descartar** tramas de posición/texto (fail-closed) y registrar el motivo, salvo modo simulación explícito.
3. **Re-resolver el manifiesto en `launchRestoredRideSession`** (con la caché de disco del punto 1) antes de arrancar la malla; si no se puede, notificar en la UI «malla sin verificar».
4. **Quitar `DEFAULT_ADMIN_KEY` del código y del panel**: exigir `ADMIN_API_KEY` en arranque (fallar si falta en producción) y no precargar la clave en el HTML.
5. **Prohibir reinstalaciones durante una rodada**: documentar y bloquear el flujo `adb install` sobre un `RideService` activo; si se reinstala, exportar antes el estado de la rodada.

### P1 — siguiente iteración

6. **Bajar el polling**: `Phase1ViewModel` debe usar 15–30 s con backoff exponencial, pausar en background (`ProcessLifecycleOwner`) y no repetir `GET /v1/groups` si no hay cambios. Hoy son ~40 req/min por móvil.
7. **Agrupar notificaciones de malla**: 116/117 en 13 min es spam. Agrupar por `setOnlyAlertOnce` + resumen cada N segundos.
8. **Persistir la rodada antes de cada parada**: `RideServiceStateStore.save()` también en `onTaskRemoved`/`onDestroy` y verificar que sobrevive a `installer_clear_app_data` (imposible: documentar que una reinstalación exige re-unirse).
9. **Verificar FCM real** con `GOOGLE_APPLICATION_CREDENTIALS` y una prueba controlada; hoy todo el camino de notificaciones es Stub.
10. **Instrumentar GATT en hardware**: test instrumentado de 2 móviles reales con `RideService` (no solo JVM), y añadir un log exportable de la sesión de malla.
11. **Rate limit**: añadir test que agote el límite y devuelva 429.

### P2 — deuda y mantenibilidad

12. **Borrar o integrar** `CameraModeManager.kt` y su test (huérfanos tras `0f0325b`); si se integran, que sea con test de UI.
13. **Actualizar `CHECKLIST.md`** al estado real (cifrado, rotación, clave de rodada ya resueltos).
14. **Dividir `LiveMapScreen.kt`** (2.800 líneas) y `Phase1Screens.kt` (4.171) en archivos por responsabilidad, siguiendo el patrón de `ViewportEdgeMarker.kt`.
15. **Versionar `docs/evidence/`** o añadirlo a `.gitignore` con una política clara; hoy hay 229 archivos en el limbo.
16. **Eliminar la duplicación `admin-dashboard/` ↔ `backend/public/`** con un único origen y *build* de copia.
17. **Implementar el chat híbrido** o retirar el tipo `TACTICAL_CHAT` del backend para no prometer lo que el cliente no usa.
18. **Revisar los 106 `TODO/FIXME`** y convertirlos en issues con prioridad.

---

## 15. Anexo A — Suites ejecutadas

| Suite | Comando | Resultado | Duración |
|---|---|---|---|
| Android | `.\gradlew.bat :app:testStandardDebugUnitTest --rerun-tasks --no-daemon --console=plain` | **BUILD SUCCESSFUL** · 668 tests · 0 fallos · 0 skipped · 119 archivos XML | 1 m 48 s |
| Backend | `PG_TEST_URL=postgres://rbs:rbs_dev_password@127.0.0.1:5433/rbs_test npm test` | **26 archivos / 176 tests verdes** | 183,82 s |
| Backend typecheck | `npx tsc --noEmit` | Sin errores | — |

> Se respetó la regla de `AGENTS.md`: Android y PostgreSQL **nunca** en paralelo.

## 16. Anexo B — Artefactos

| Artefacto | Ruta |
|---|---|
| Logcat TECNO (main/system/events/crash/services/apk) | `docs/evidence/field_return_20261125/TECNO_*` |
| Logcat REDMI (ídem) | `docs/evidence/field_return_20261125/REDMI_*` |
| Copias Room | `docs/evidence/field_return_20261125/{TECNO,REDMI}_databases_ruta_biker_sync.db` |
| APK extraído del TECNO | `C:\Users\ozmar\AppData\Local\Temp\opencode\installed_rbs_pull.apk` |
| Scripts de análisis | `C:\Users\ozmar\AppData\Local\Temp\opencode\*.py`, `*.sh` |

## 17. Anexo C — NO ENCONTRADO / PENDIENTE

| Ítem | Estado |
|---|---|
| Causa GATT exacta del regreso sin peers | **NO ENCONTRADA** (sin logcat de la app) |
| Autor de las 12 reinstalaciones | **NO CONFIRMADO** (evidencia: `caller=com.android.shell`, uid 1000) |
| Test de rate limit de auth/invitaciones | **NO ENCONTRADO** |
| `npm audit` | **PENDIENTE** (no ejecutado) |
| `lint` Android | **PENDIENTE** |
| FCM en vivo | **NO VERIFICADO** (modo Stub) |
| Play Integrity / ofuscación | **PENDIENTE** (según CHECKLIST) |
| `versionCode` del APK instalado | **NO VERIFICADO** (solo `versionName 0.1.0`) |
| Tráfico HTTP durante la rodada | **CERO** registrado (backend caído) |
