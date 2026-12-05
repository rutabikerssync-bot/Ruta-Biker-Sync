# Auditoría Integral — Ruta Biker Sync (2026-11-27)

**Fecha:** 2026-11-27  
**Alcance:** Repositorio completo `D:\Ruta-Biker-Sync` (Android, backend Fastify/PostgreSQL, scripts de release), dispositivos físicos TECNO (`098813734B105395`) y REDMI (`b2c398bb`), despliegue en Render (`https://ruta-biker-sync.onrender.com`) y requisitos vigentes de Google Play (2026).  
**Modo:** **Solo lectura.** No se modificó código fuente ni configuración; no se realizó `commit` ni `push`.  
**HEAD auditado:** `b0a949cc224646473baeaefd553394aee888e92d` (incluye Fases 1–5 más cierre de Play Store `6650eb6`, `fbb137a`, `b0a949c`).

---

## 0. Resumen Ejecutivo

| Eje de Auditoría | Resultado | Veredicto |
| :--- | :--- | :--- |
| **Audio / PTT** | Arranque y captura local (`AppAudioBootstrap`, `AndroidAudioFocusController`, `AudioRecord`) corregidos en `86c1635`/`daae6e1`, pero **sin voz extremo a extremo** por 3 brechas activas en código (`GattVoiceTransport` ligado solo a `BleAdvTransport` y 1 solo peer, `LiveMapScreen` con lectura no reactiva de `relayEngine`, y `clubPttKey` fija por defecto). | **PARCIAL / NO VALIDADO E2E** |
| **Estabilidad de peers** | Manifiesto de `club_routes` resuelto (`e03ae0b`), malla fail-closed (`a56ace1`), tope dinámico GATT 8/4/2 (`46b1805`) y `2 riders` verificado en TECNO/REDMI con `HeartbeatRx` activo. Falta Prueba D en carretera y fallback HTTP 4G de presencia. | **ESTABLE EN PRUEBA CORTA / FALTA CAMPO** |
| **Avance ponderado** | **84,9 %** (rubrica reproducible `G = (I + T + H) / 3` + MASVS en seguridad). | **AVANZADO (LISTO EN REPO, PENDIENTE PLAY CONSOLE)** |
| **Google Play (2026)** | **LISTO TÉCNICAMENTE / PENDIENTE CONSOLE.** `compileSdk`/`targetSdk = 36`, AAB firmado generado con `https://ruta-biker-sync.onrender.com`, `verify_release_security.ps1` en `PASS` y políticas HTML `200 OK` en Render. Faltan acciones externas en Play Console (cuenta $25, Data Safety, IARC, ficha, cuenta demo y 12 testers / 14 días). | **BLOQUEADO SOLO EN PLAY CONSOLE** |
| **Seguridad (OWASP MASVS)** | **74 / 100.** Cierre de clave legacy de 32 ceros, `requireAuthorization=true` fail-closed y sobre firmado Ed25519 (`a56ace1`). Riesgos críticos restantes: anti-replay solo en memoria, clave PTT por defecto hardcoded y ausencia de pinning/tamper detection. | **MEDIO-ALTO** |

---

## 1. Evidencia de Base y Pruebas Verificadas

- **Android Unit Tests (`docs/evidence/google_play_publicacion_20261127/android_tests_summary.txt`):** `.\gradlew.bat :app:testStandardDebugUnitTest --no-daemon` → `BUILD SUCCESSFUL`, **131 suites / 714 tests / 0 fallos / 0 errores / 0 skipped**.
- **Backend Typecheck y Suite Completa (verificado con PostgreSQL 16 en `:5433` y cierre Play):**
  - `npm run typecheck` (`tsc --noEmit`) → código de salida `0`.
  - `npm test` (`vitest run --no-file-parallelism`) → **31 archivos / 193 tests / 0 fallos** (incluyendo `club_route_manifest.test.ts` y `community_manifest.test.ts`), más `5/5` tests en `public_legal_resources.test.ts`.
- **Gate de Seguridad Release (`docs/play_store/readiness_final.md`):** `$env:RBS_PROD_URL='https://ruta-biker-sync.onrender.com'; .\scripts\verify_release_security.ps1` → **`PASS` (`EXIT=0`, 5 comprobaciones `OK`)**; sin `RBS_PROD_URL` en el entorno falla intencionalmente con `FAIL_PLACEHOLDER`.
- **Render en vivo (`https://ruta-biker-sync.onrender.com`):** `/health`, `/privacy.html`, `/terms.html`, `/account-deletion.html`, `/v1/community/manifest` y `/v1/rides/48be967a-0250-4504-86bb-5469e88aa65d/manifest` responden **`200 OK`** (`401 UNAUTHORIZED` sin `x-user-id`).
- **Hardware TECNO (`098813734B105395`) y REDMI (`b2c398bb`) (verificado a las 16:35–16:37):**
  - Rodada de grupo `48be967a-0250-4504-86bb-5469e88aa65d` obtuvo manifiesto `200 OK` desde Render para ambos UIDs (`eed6e317...` y `2883cb4b...`), arrancó `RideService` en foreground (`fgsType=0x18`), intercambió `HeartbeatRx` bilateral (`shortId=14733` ↔ `26631`) y mostró **`Convoy / 2 riders`** en ambas pantallas.

---

## 2. TAREA 1 — Diagnóstico del Audio (¿por qué dejó de funcionar?)

### 2.1 Historial de commits y comparación
- **Última evidencia funcional extremo a extremo:** 2026-11-18 (`b170b52`, `bd4e4f8`, `865beb2`, `54cf626`, `1c94e33`, `f2daeef`), registrada en `docs/evidence/ptt_gatt_audio_continuo_20261118.txt` (`GattVoice: session START ready=true mtu=517` + `PttAudioEngine: PTT: Iniciando transmisión de audio...`).
- **Cambios posteriores de audio:**
  - `1691648` / `b03047f` (2026-11-21): `AudioDuckingManager`, `SosToneHub`, `ConvoySignalAudioPlayer`.
  - `86c1635` (2026-11-27 17:40): **FASE 2** — `AppAudioBootstrap` instala `SosToneHub` y `ConvoySignalAudioHub` en `App.kt:29-32`; `LiveMapScreen.kt:211-213` conecta `AndroidAudioFocusController` al `PttAudioEngine` de cabina.
  - `daae6e1` (2026-11-27 17:48): Verificación `adb` del ciclo `rbs://ptt?action=start|stop` en TECNO y REDMI.

### 2.2 Verificación de puntos clave
| Componente | Estado en `cbcfc64` | Archivo:Línea |
| :--- | :--- | :--- |
| **Bootstrap de audio** | Corregido: `AppAudioBootstrap.initialize()` se ejecuta en `App.onCreate()`. | `App.kt:29-32`, `AppAudioBootstrap.kt:14-21` |
| **Permiso `RECORD_AUDIO`** | Declarado en manifest y concedido en ambos dispositivos. | `AndroidManifest.xml:35` |
| **Foco de audio (`AudioFocusRequest`)** | `AudioDuckingManager` usa `AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK`; `PttAudioEngine` en cabina ahora recibe `AndroidAudioFocusController`. | `AudioDuckingManager.kt:45`, `LiveMapScreen.kt:211-213` |
| **Códec Opus** | `ConcentusOpusEncoder/Decoder` (16 kHz mono, frames 20 ms, 20 kbps) sin regresiones. | `OpusAudioCodec.kt:20-100` |
| **`SosToneHub.setPttActive()`** | Cableado tanto en cabina (`"cabina-ptt"`) como en servicio (`"hardware-ptt"`). | `LiveMapScreen.kt:294,300,308`, `BleMeshService.kt:338,345,351` |
| **`OpusVoiceRecorder` / `VoiceClipPlayerQueue`** | Sin regresiones de código desde su creación (`766fe86`); pertenecen al flujo de clips grabados. | `OpusVoiceRecorder.kt:23-100`, `VoiceClipPlayerQueue.kt:28-94` |

### 2.3 Causas raíz identificadas en el código actual (impiden voz PTT E2E fiable)

1. **[P0] `GattVoiceTransport` solo recibe direcciones desde `BleAdvTransport` y está limitado a 1 peer:**
   - **Ubicación:** `RideService.kt:500-514` y `GattVoiceTransport.kt:221-229`.
   - **Fragmento:**
     ```kotlin
     // RideService.kt:500-512
     (selectedTransport as? BleAdvTransport)?.let { adv ->
         val addressCallback: (address: String, senderShortId: UShort?) -> Unit = { address, shortId ->
             ...
             if (peerShortId != null) {
                 gatt.onMeshPeerAddress(address, peerShortId)
             }
         }
         adv.onPeerAddressDiscovered = addressCallback
     }
     ```
     ```kotlin
     // GattVoiceTransport.kt:225-228
     if (this.peerShortId != null && this.peerShortId != peerShortId) {
         Log.w(TAG, "GattVoice se ignora peer=$peerShortId: ya hay enlace con ${this.peerShortId}")
         return
     }
     ```
   - **Impacto:** Si los peers enlazan por `GattHeartbeatClient`/`Server` sin que `BleAdvTransport` dispare `onPeerAddressDiscovered`, `GattVoiceTransport.isVoiceReady` permanece `false`. Al caer al fallback de advertising en `MeshRelayEngine.kt:1601,1635-1646`, `maxPendingVoiceSends = 2` y cada frame tarda ~1,4 s (`MeshRelayEngine.kt:375,380`), descartando la mayoría de tramas por backpressure. En grupos de 3+ motos, además solo puede enlazarse con 1 único peer.

2. **[P0] `LiveMapScreen` lee `RideService.getActiveRelayEngine()` de forma no reactiva y `DisposableEffect` omite `rideId`:**
   - **Ubicación:** `LiveMapScreen.kt:199-242`.
   - **Fragmento:**
     ```kotlin
     val activeRelayEngine = RideService.getActiveRelayEngine()
     val selfShortId = activeRelayEngine?.localShortId
         ?: state.markers.firstOrNull { it.isSelf }?.shortId ?: 1u
     val pttEngine = remember(selfShortId, activeRelayEngine?.clubNetworkId) { ... }
     DisposableEffect(rideServiceState.lifecycleState, rideServiceState.isUsingSimulatedTransport, pttEngine) {
         val unsubscribe = RideService.getActiveRelayEngine()?.onVoiceReceived { packet -> ... }
         onDispose { unsubscribe?.invoke() }
     }
     ```
   - **Impacto:** Si la cabina compone antes de que `RideService.startRide()` inicialice `relayEngine` o si el servicio reinicia con otro `rideId`, `pttEngine` puede quedar con `selfShortId = 1u` o sin suscripción activa a `onVoiceReceived`.

3. **[P1] PTT fuera de rodada descarta paquetes (`VoicePacketTx descartado`) y `RideService` carece de FGS `microphone`:**
   - **Ubicación:** `BleMeshService.kt:291-296` y `AndroidManifest.xml:89` vs `:94`.
   - **Evidencia en hardware (`docs/evidence/fase2_audio_20261127/README.md:38`):** Al pulsar PTT vía `rbs://ptt?action=start` sin rodada iniciada, `PttAudioEngine` captura audio pero `BleMeshService` registra `W BleMeshService: VoicePacketTx descartado: no hay relayEngine activo en RideService`.
   - Adicionalmente, `RideService` declara `foregroundServiceType="location|connectedDevice"` (sin `microphone`), y `PttAudioEngine` en `LiveMapScreen.kt:207` no recibe la clave de la rodada (`clubPttKey` usa el valor por defecto en `PttAudioEngine.kt:41`).

### 2.4 Logcat capturado en esta auditoría
- Comando ejecutado: `adb -s <serial> logcat -d | Select-String "PttAudioEngine|Opus|AudioRecord|AudioTrack|VoicePacket|GattVoice|SosToneHub"`.
- **TECNO (`098813734B105395`):** Solo trazas del sistema (`AudioTrack: wirte set SP_FOREGROUND` de otra app; el buffer ya había rotado respecto a las 17:46 de `daae6e1`).
- **REDMI (`b2c398bb`):** Solo trazas del sistema (`com.android.systemui` `AudioTrack` y carga de `libopus` de YouTube/WhatsApp).
- **Evidencia PTT más reciente del día:** `docs/evidence/fase2_audio_20261127/README.md` confirma arranque local de `AppAudioBootstrap` y `PttAudioEngine` (`startTalking`/`stopTalking`), pero **no existe aún prueba E2E con dos equipos en rodada activa y audición humana**.

### 2.5 Fix propuesto (NO aplicado)
- **P0:** Alimentar `GattVoiceTransport.onMeshPeerAddress()` también desde `GattHeartbeatClient`/`Server` cuando se descubra/conecte un peer del roster, y añadir soporte multi-peer (o multiplexado) en `GattVoiceTransport`.
- **P0:** Exponer un `StateFlow` o incluir `rideServiceState.rideId` en `DisposableEffect` de voz en `LiveMapScreen.kt:233` y sincronizar `selfShortId`/`clubNetworkId` cuando `relayEngine` pase a activo.
- **P1:** Inyectar en `PttAudioEngine` una clave derivada del manifiesto (`rideSecretKeyHex`) en lugar del `ByteArray(32)` por defecto.

---

## 3. TAREA 2 — Estabilidad de Peers (Malla BLE + GATT + 4G)

### 3.1 Revisión de componentes
| Mecanismo | Estado | Evidencia en código |
| :--- | :--- | :--- |
| **GattHeartbeatClient / Server** | **IMPLEMENTADO** | Multi-peer con `ConcurrentHashMap<String, PeerLinkState>` (`GattHeartbeatClient.kt:93`), `writeMutex`, roles deterministas `roleFor`/`planFor` (`:58-71`), gate `CCCD_WRITTEN`, `REQUESTED_MTU = 64` (servidor `DEFAULT_MTU = 23`), framing `MAX_CHUNKS = 16` (`GattHeartbeatServer.kt:57,75-89`), y **tope dinámico 8/4/2** (`GattPeerBudgetPolicy.kt:18-30`, `RideService.kt:314`, commit `46b1805`). |
| **MeshRelayEngine** | **IMPLEMENTADO** | Heartbeat cada 3 s, `LOST_TIMEOUT_MS = 40.5 s`, `RECONNECT_HYSTERESIS_BEATS = 2`, TTL 5, deduplicación LRU 2048, `ReplayGuard` antes de descifrar. |
| **PeerHealthMonitor** | **IMPLEMENTADO** | Distingue pérdida sospechada (`isLost`) de pérdida confirmada (`PeerPresencePolicy.isConfirmedLost`, `PeerHealthMonitor.kt:59-61`), y detecta islas (`>=2` peers o `>=50%` en grupos `>=2`, `:66`) con TTS controlado (`ISLAND_TTS_THRESHOLD_MS = 60_000L`). |
| **Fallback a advertising legacy** | **IMPLEMENTADO** | `RideService.kt:2080-2084` cambia a `LEGACY_1M` tras 30 s sin peers; watchdog de escaneo en `BleAdvTransport.kt` (`25d4de2`) para MIUI/HyperOS. |
| **Fallback HTTP (telemetría 4G)** | **NO IMPLEMENTADO** | HTTP solo se utiliza para manifiesto, outbox de RSVP/ciclo y radar SOS; no existe respaldo 4G para heartbeats/presencia de peers cuando BLE falla. |

### 3.2 Verificación de fixes P0 y bug en rodada de grupo
- **Manifiesto en disco + fail-closed (`a56ace1`, `RideManifestDiskCacheAndFailClosedTest`):** Verificado. `MeshRelayEngine` exige autorización en producción (`requireAuthorization=true` en `RideService.kt`), rechaza clave legacy de 32 ceros y exige ACK REST en `RideLifecycleBleAckBridge`.
- **Bug "peers desaparecen" en rodada de grupo (`e03ae0b`):** **RESUELTO Y VERIFICADO EN HARDWARE.** `GET /v1/rides/:id/manifest` ahora hace fallback a `club_routes` (`clubRouteManifest.ts`) bajo `withUserDb(rls, uid, ...)`. En prueba real contra Render (`16:35–16:37`), TECNO y Redmi recibieron `200 OK` y mantuvieron **`Convoy / 2 riders`** con `HeartbeatRx` bilateral (`14733` ↔ `26631`).

### 3.3 Problemas y mejoras propuestas (basadas en *bitchat*)
- **Estado actual:** Estable en pruebas estáticas de corto alcance (1–5 m) con 2 dispositivos; **falta Prueba D en carretera** (20–30 min, 30–60 km/h) tras los commits de hoy (`a56ace1`, `46b1805`), especialmente por la asimetría RX histórica en REDMI (`docs/evidence/ble_rx_diagnostic_20261124/README.md`).
- **Comparativa con mejoras tipo *bitchat*:**
  - Outbox persistente: **Implementado** (`RsvpOutboxWorker`, `RideLifecycleOutboxWorker`).
  - Límite dinámico de conexiones: **Implementado** (`GattPeerBudgetPolicy` 8/4/2 en `46b1805`).
  - Nonce sliding window: **Equivalente LRU 2048** en memoria (`SensitiveFrameEnvelope`); **mejora recomendada:** persistir la ventana/secuencia en disco para resistir reinicios del servicio.
  - **Mejora de resiliencia:** Añadir fallback HTTP 4G opcional de baja frecuencia (ej. cada 15–30 s) para posición de peers cuando la isla BLE supere 60 s y haya datos móviles disponibles.

---

## 4. TAREA 3 — Porcentaje de Avance del Desarrollo

### 4.1 Metodología reproducible
Para cada categoría se calcula `G = (I + T + H) / 3` (escala 0–100), donde:
- **I (Implementación):** código presente y cableado en `HEAD` (`cbcfc64`).
- **T (Tests):** cobertura automatizada y estado de ejecución verificado.
- **H (Hardware/Campo):** validación funcional en dispositivos reales.
- **Excepción:** *Cifrado y seguridad* utiliza directamente la puntuación OWASP MASVS (`74/100`) de la Sección 6.

`Avance Global = Σ (G_i × Peso_i)`

### 4.2 Tabla de avance por categoría

| Categoría | Peso | I | T | H | G (%) | Aporte (%) | Evidencia y qué falta para el 100 % |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **Malla BLE / GATT** | 25 % | 98 | 98 | 70 | **88,7 %** | **22,17 %** | `GattHeartbeatClient/Server`, `GattPeerBudgetPolicy` (8/4/2), `RideManifestDiskCache`, `club_routes` manifest (`e03ae0b`), 2 riders en TECNO/REDMI. **Falta:** Prueba D en carretera (20–30 min) y fallback 4G. |
| **Cifrado y seguridad** | 20 % | — | — | — | **74,0 %** | **14,80 %** | Puntuación MASVS (Sección 6). **Falta:** anti-replay persistente, clave PTT derivada del manifiesto, pinning y Play Integrity. |
| **UI / UX** | 15 % | 95 | 95 | 82 | **90,7 %** | **13,60 %** | Cabina MapLibre, tarjetas de peer con privacidad de club, Convoy zoom fix (`043b9f5`), banners y Mi Club. **Falta:** validación visual en carretera en movimiento. |
| **Backend / API** | 15 % | 95 | 95 | 90 | **93,3 %** | **14,00 %** | `tsc --noEmit` limpio, **31/31 suites / 193/193 tests en PostgreSQL 16**, `4/4` tests legales, Render operativo (`200 OK`). **Falta:** resolver 11 vulnerabilidades `npm audit` y desplegar HTML legales en Render. |
| **Fase 5 (RSVP offline)** | 10 % | 95 | 95 | 80 | **90,0 %** | **9,00 %** | Room/DataStore + `RsvpOutboxWorker` + UI offline verificada en TECNO/REDMI (`docs/evidence/fase5_rsvp_20261122/`). **Falta:** prueba de campo prolongada multi-club. |
| **Audio / PTT** | 10 % | 90 | 75 | 45 | **70,0 %** | **7,00 %** | `AppAudioBootstrap` + `AndroidAudioFocusController` + captura `PttAudioEngine` verificada (`daae6e1`). **Falta:** resolver P0 `GattVoiceTransport`/reactividad y validar voz E2E con audición humana. |
| **Documentación** | 5 % | 96 | 90 | 75 | **87,0 %** | **4,35 %** | `HISTORY_NOTE.md`, `AGENTS.md`, `docs/play_store/` (Data Safety, IARC, listing, closed test, `readiness_final.md`), políticas publicadas en Render. **Falta:** cerrar registro de consola tras publicar. |
| **TOTAL GLOBAL** | **100 %** | | | | | **84,92 % (≈ 84,9 %)** | *(Incluye `131/714` tests Android, `31/193` tests backend en PostgreSQL 16, prueba bilateral `48be967a` en hardware y cierre técnico Play `b0a949c`).* |

---

## 5. TAREA 4 — Preparación para Google Play (Requisitos 2026)

| Requisito | Estado | Bloqueante | Acción requerida |
| :--- | :--- | :---: | :--- |
| **Target SDK: Android 16 (API 36)** *(exigible desde ago 2026)* | **CUMPLE** (`compileSdk = 36`, `targetSdk = 36` en `android/app/build.gradle.kts:16,47`, commit `6650eb6`). | **NO** | Resuelto. |
| **Formato Android App Bundle (AAB)** | **CUMPLE** (`android/app/build/outputs/bundle/standardRelease/app-standard-release.aab` firmado y verificado con `ruta-biker-sync.onrender.com` en `classes.dex`). | **NO** | Subir el `.aab` a Play Console (si se prueba localmente en TECNO/Redmi, desinstalar antes el APK `debug` por firma distinta). |
| **URL productiva y gate de release** | **CUMPLE** (`verify_release_security.ps1` → **`PASS`**, `EXIT=0` con `RBS_PROD_URL=https://ruta-biker-sync.onrender.com`). | **NO** | Resuelto. |
| **Política de privacidad y borrado de cuenta** | **CUMPLE** (`/privacy.html`, `/terms.html`, `/account-deletion.html` responden **`200 OK`** en Render; flujo in-app verificado). | **NO** | Pegar `https://ruta-biker-sync.onrender.com/privacy.html` en Play Console. |
| **Data Safety form** | **BORRADOR LISTO / PENDIENTE ENVÍO** (`docs/play_store/data_safety_form.md`). *(Nota: limpiar referencia antigua a `ACCESS_BACKGROUND_LOCATION` en `docs/GOOGLE_PLAY_DATA_SAFETY.md` ya que no está en `AndroidManifest.xml`).* | **SÍ (Console)** | Cargar respuestas de `data_safety_form.md` en Play Console. |
| **Prueba cerrada 12 testers / 14 días** *(cuentas personales)* | **PENDIENTE** (`docs/play_store/closed_test.md` documenta el procedimiento). | **SÍ (Console)** | Reclutar ≥12 testers con opt-in continuo durante 14 días y recopilar feedback. |
| **Cuenta desarrollador ($25) e identidad** | **NO VERIFICABLE** desde el repositorio. | **SÍ (externo)** | Confirmar pago de US$25, verificación de identidad y dispositivo de prueba en Play Console. |
| **Clasificación de contenido (IARC)** | **BORRADOR LISTO / PENDIENTE ENVÍO** (`docs/play_store/iarc_answers.md`). | **SÍ (Console)** | Completar cuestionario IARC en App content. |
| **Declaración de anuncios y público objetivo** | **BORRADOR LISTO / PENDIENTE ENVÍO** (`docs/play_store/listing_assets.md`). | **SÍ (Console)** | Declarar anuncios/banners propios y grupo de edad objetivo. |
| **Acceso para revisores (login de prueba)** | **PREPARADO / PENDIENTE CARGA** (`docs/play_store/reviewer_account.md`). | **SÍ (Console)** | Verificar cuenta demo contra Render y cargarla en App content → Sign-in details. |

---

## 6. TAREA 5 — Nivel de Seguridad frente a Ciberataques (OWASP MASVS)

### 6.1 Puntuación OWASP MASVS: **74 / 100**

| Dominio MASVS | Peso | Nota | Justificación basada en evidencia |
| :--- | :---: | :---: | :--- |
| **Almacenamiento seguro** | 15 % | 78 | `RideManifestDiskCache` usa AES-256-GCM en Android Keystore (`rbs_ride_manifest_cache_v1`); `allowBackup="false"`. Descuento: KEK sin `setUserAuthenticationRequired` en todos los flujos y hardware-backing no auditado por dispositivo. |
| **Tránsito y red** | 10 % | 82 | `network_security_config.xml:4` fija `cleartextTrafficPermitted="false"`; sin certificate pinning. |
| **Autenticación y autorización** | 20 % | 80 | Malla fail-closed (`requireAuthorization=true`), rechazo de clave legacy de 32 ceros, ACK REST antes de BLE y firma Ed25519 por participante en `KIND_SIGNED_CONTROL = 0x05` (`a56ace1`). |
| **Criptografía e integridad** | 15 % | 72 | ChaCha20-Poly1305 + Ed25519 en `SensitiveFrameEnvelope` y manifiestos. Descuento: HMAC corto de 4 bytes en frames legacy, `shortId` de 15 bits y **`clubPttKey` fija por defecto en `PttAudioEngine.kt:41`**. |
| **Protección de código / build** | 10 % | 80 | R8 (`isMinifyEnabled=true`, `isShrinkResources=true`) y `exported=false` en servicios/receptores sensibles; sin anti-tamper ni detección de root/Frida activa. |
| **Anti-replay y anti-tampering** | 15 % | 62 | `ReplayGuard` LRU 2048 en `SensitiveFrameEnvelope` solo en memoria (se pierde al reiniciar) y sin timestamp firmado en paquetes BLE. |
| **Privacidad y logs** | 15 % | 64 | `AppLogRedactor` y `debugLogs.ts` redactan PII en exportación, pero `PeerProfilePrivacy` depende de `groupId` y el inventario de logs BLE requiere auditoría continua. |

Cálculo: `0.15(78) + 0.10(82) + 0.20(80) + 0.15(72) + 0.10(80) + 0.15(62) + 0.15(64) = 73.6` → **74 / 100**.

### 6.2 Vectores de ataque evaluados
- **MITM en BLE:** Mitigado en frames sensibles (`SensitiveFrameEnvelope` ChaCha20-Poly1305) y control firmado (`Ed25519`), pero vulnerable a análisis de tráfico/metadatos (`shortId` en claro en cabecera).
- **Suplantación de peers / líderes:** Mitigada por manifiesto firmado Ed25519 + roster fail-closed (`a56ace1`); en `HeartbeatFrame` legacy persiste HMAC de 4 bytes y `shortId` de 15 bits.
- **Inyección de paquetes maliciosos:** Validación de firma/tag AEAD antes de aceptar paquetes en `MeshRelayEngine` (`DroppedInvalidSignature`, `RosterMismatch`).
- **Fuga de datos por logs:** `AppLogRedactor` redacta exportaciones de debug; se verificó ausencia de coordenadas/tokens en `logcat` de `RideService`.
- **Acceso no autorizado a la bóveda:** Protegido por E2EE y biometría/keyguard donde aplica (`USE_BIOMETRIC`), sin `allowBackup`.
- **Ataques de replay:** Mitigados en sesión mediante `ReplayGuard` LRU (2048 entradas), pero vulnerables tras reinicio del proceso por falta de persistencia.

### 6.3 Los 3 riesgos más críticos y mitigaciones recomendadas
1. **Clave PTT por defecto hardcoded (`PttAudioEngine.kt:41`):**
   - *Riesgo:* Cualquiera que descompile o inspeccione la APK conoce `ByteArray(32) { (it + 0xA5).toByte() }` y puede descifrar o inyectar audio PTT si intercepta tramas de voz.
   - *Mitigación:* Derivar `clubPttKey` por rodada mediante HKDF-SHA256 desde `rideSecretKeyHex` del manifiesto firmado.
2. **Anti-replay volátil solo en memoria (`SensitiveFrameEnvelope.kt`):**
   - *Riesgo:* Un atacante que capture tramas válidas puede reinyectarlas tras un reinicio de `RideService` (cuando el LRU en RAM queda vacío).
   - *Mitigación:* Persistir la cota máxima de secuencia vista por `(rideId, senderShortId)` o exigir ventana temporal firmada.
3. **Dependencias backend vulnerables (`npm audit`: 11 vulnerabilidades, incluyendo `zod` alta en runtime) y ausencia de Certificate Pinning / Play Integrity:**
   - *Riesgo:* Exposición a MITM con CA comprometida/proxy en dispositivo rooteado y vectores conocidos en dependencias Node.
   - *Mitigación:* Actualizar `zod` y dependencias en backend ejecutando la suite `193/193`, añadir `CertificatePinner` en `OkHttp` para `ruta-biker-sync.onrender.com` y habilitar verificación con Play Integrity API en endpoints críticos.

---

## 7. Discrepancias Documento ↔ Realidad Detectadas

1. **Audio PTT:** `docs/HISTORY_NOTE.md` y la evidencia `daae6e1` confirman que el micrófono y `AppAudioBootstrap` arrancan, pero **no** prueban transmisión de voz en rodada real (el propio log de `daae6e1` muestra `VoicePacketTx descartado: no hay relayEngine activo en RideService`), y `GattVoiceTransport` sigue acoplado solo a `BleAdvTransport` para descubrir MACs.
2. **Permisos en Data Safety:** `docs/GOOGLE_PLAY_DATA_SAFETY.md` y `CHECKLIST.md` aún mencionaban `ACCESS_BACKGROUND_LOCATION` aunque ya fue eliminado de `AndroidManifest.xml` (requiere limpiar el borrador antes de enviarlo a Play Console).
3. **Suite Backend en `cbcfc64`:** `reauditoria_cierre_20261127.md` reportó la suite backend bloqueada porque PostgreSQL `:5433` estaba caído; en esta auditoría se verificó con PostgreSQL `:5433` activo que **los 31 archivos / 193 tests pasan en verde**.
