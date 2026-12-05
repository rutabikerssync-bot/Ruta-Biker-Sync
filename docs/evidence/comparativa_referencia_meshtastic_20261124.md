# Comparativa: Ruta Biker Sync vs. documentación de referencia Meshtastic

**Fecha:** 2026-11-24  
**Alcance:** solo lectura de código/docs. No se modificó código, APK, umbrales, GATT, cifrado ni protocolo.  
**Estado:** Fase 1 NO validada; Commit 4 diferido; diagnóstico BLE de REDMI abierto. El commit de UI `191ba7b` es una entrega separada y no resuelve la asimetría RX.

La documentación aportada por el operador describe Meshtastic (LoRa, MQTT, waypoints compartidos, AR, unidades por región, Navigation 3, transportes BLE/USB/TCP, hardware dedicado, etc.). Este documento separa lo que **existe realmente en RBS**, lo que es **equivalente con otro nombre** y lo que **no existe**, para evitar importar conceptos ajenos a nuestro stack BLE/GATT.

**Nota de orden:** F) Resumen ejecutivo y G) Implicaciones para Prueba D se sitúan al final para incorporar H) Persistencia, I) Base de código, J) Módulos KMP, K) Navegación, L) Transporte y M) Hardware.

---

## A) Mapa / waypoints

| Referencia | Estado en RBS | Archivo:línea | Diferencia |
|---|---|---|---|
| Mapa operativo | **SÍ EXISTE**. Mapa en vivo con MapLibre y capa de corredor. | `feature/livemap/LiveMapScreen.kt:98-112`, `:911-919`, `:2513-2529` | Meshtastic usa su propio mapa de nodos; RBS usa MapLibre 11.5.2 para ruta, GPS y marcadores de convoy. |
| “Waypoints” | **EXISTEN solo como puntos de ruta GPX/polilínea**, no como objetos compartidos por malla. | `LiveMapScreen.kt:607-609`, `:2499-2513`; `feature/routes/GpxManager.kt:152-169` | En Meshtastic un waypoint es un dato compartible entre nodos. En RBS son vértices de la ruta activa. |
| Waypoints compartidos Mesh | **NO EXISTE**. | Búsqueda literal sin resultados en `src/main/java` | No inventar equivalencia entre puntos GPX y waypoints Meshtastic. |
| Clustering de nodos | **NO EXISTE**. Hay proyección de marcadores sobre la ruta. | `feature/livemap/ConvoyRouteProjection.kt:52`; `LiveMapScreen.kt:2689-2690` | No agrupa nodos Meshtastic; ordena/ubica marcadores de convoy. |
| AR / Site Planner | **NO EXISTE**. | Búsqueda literal sin resultados | No hay vista aumentada ni planificador de cobertura RF. |
| Filtros Meshtastic de mapa | **NO EXISTE**. | Búsqueda literal sin resultados | RBS filtra por estado de convoy/fix GPS, no por nodos, canales ni métricas LoRa. |
| HUD/overlay del monitor | **EXISTE** dentro de la cabina/mapa, con origen propio. | `LiveMapScreen.kt:150`, `:208-213`, `:2356` | Es HUD de RBS; no presentarlo como pantalla de nodos Mesh. |

**Riesgo para Prueba D:** el mapa y el HUD son superficies de observación, pero no sustituyen a los tags del motor (`HeartbeatRx`, `FragmentRxRaw`, `FragmentReassembled`).

---

## B) Unidades / localidad

| Referencia | Estado en RBS | Archivo:línea | Diferencia |
|---|---|---|---|
| Strings de unidades | **EXISTEN como UI declarada**: `settings_units_label`, `settings_unit_metric`, `settings_unit_imperial`, `settings_saved_toast`. | `res/values/strings.xml:206-208`, `:221`; `values-en/strings.xml:202-204`, `:217`; `values-pt/strings.xml:202-204`, `:217` | Declaración textual no equivale a configuración funcional. |
| Consumidor Kotlin de esos strings | **NO EXISTE**. | Búsqueda literal sin resultados en `src/main/java` | No hay selector cableado que cambie km/mi o km/h/mph. |
| Distancia | **SÍ EXISTE**, fija en m/km con `Locale.US`. | `feature/livemap/LeaderDistanceFormatter.kt:12-24` | Evita comas decimales; no respeta preferencia regional. |
| Velocidad | **SÍ EXISTE**, fija en km/h. | `LiveMapScreen.kt:977-996`; `core/mesh/HeartbeatFrame.kt:13`; `core/protocol/MeshPacket.kt:17` | El protocolo codifica `speed_kmh`; no hay conversión a mph. |
| Otros formateos numéricos | **SÍ EXISTEN** con `Locale.US`. | `feature/badges/RankAndBadgesScreen.kt:245`; `GamificationProfileScreen.kt:322`, `:354` | Estabilidad de formato, no preferencia de unidades. |
| °F / mi / mph | **NO EXISTEN como unidades funcionales**. | Solo `strings.xml:206-208` | No presentar imperial como soportado. |

**Riesgo para Prueba D:** registrar distancia/velocidad en m/km y km/h; no reinterpretarlas como unidades Meshtastic.

---

## C) Configuración radio / usuario

| Referencia | Estado en RBS | Archivo:línea | Diferencia |
|---|---|---|---|
| Perfil y visibilidad | **SÍ EXISTEN** en preferencias locales. | `feature/auth/ProfileRepository.kt:36-60`, `:68-95` | Claves `profile_visibility` y `motorcycle_visibility`; no son canales/roles de nodo. |
| Identidad de piloto | **SÍ EXISTE**: `shortId` UShort por participante/manifiesto. | `MeshConvoyStatusScreen.kt:533`, `:660`, `:897-899`; `RideService.kt:1713-1714` | No es node number de firmware Meshtastic. |
| Roles de convoy | **SÍ EXISTEN como texto táctico de rodea**. | `MeshConvoyStatusScreen.kt:124-126`, `:614`, `:666` | No son roles de firmware (`CLIENT`, `ROUTER`, etc.). |
| Modo de radio BLE | **SÍ EXISTE**: `LEGACY_1M`, `EXTENDED_1M`, `EXTENDED_CODED_PHY`. | `MeshConvoyStatusScreen.kt:330-345`; `BleAdvTransport.kt:74-83`, `:175-193` | Es advertising BLE entre teléfonos, no preset/región LoRa. |
| LPN local | **NO IMPLEMENTADO**; texto “No implementado aún”. | `MeshConvoyStatusScreen.kt:353-358` | No confundir con bajo consumo de nodo Meshtastic. |
| Región LoRa / MQTT / presets de módem | **NO EXISTEN**. | Búsqueda literal sin resultados | RBS no configura banda, uplink ni modem preset LoRa. |
| Cifrado | **SÍ EXISTE**, ChaCha20-Poly1305 y Ed25519 propios de RBS. | `feature/mesh/TacticalChatScreen.kt:146`, `:337`; `RideMeshAuthorization.kt:12` | No es esquema Mesh LoRa y no debe modificarse. |
| TTL / saltos / prioridad | **SÍ EXISTEN** en protocolo RBS. | `core/transport/Transport.kt:33-44`; `MeshRelayEngine.kt:46-54`, `:1067-1068` | TTL/hops propios, no `hop_limit` Meshtastic. |

> **Advertencia:** el commit `191ba7b` es una corrección UI-only del monitor y el diagnóstico BLE de REDMI sigue abierto (`protocolo_prueba_d.txt:3`). Eso **no autoriza** importar región LoRa, MQTT, presets, roles de firmware ni seguridad Meshtastic, ni modificar GATT, cifrado, protocolo, umbrales o transporte (`docs/AGENTS.md:5`; `docs/NEXT_AGENT_WORKPLAN.md:100-104`).

---

## D) Medidor de señal

| Referencia | Estado en RBS | Archivo:línea | Diferencia |
|---|---|---|---|
| Niveles RSSI | **SÍ EXISTEN**: `EXCELLENT`, `GOOD`, `FAIR`, `CRITICAL`. | `MeshConvoyStatusScreen.kt:41-55` (verificado) | Clasificación BLE propia, no calidad de radio LoRa. |
| Umbrales | **SÍ EXISTEN**: −65, −75, −85 dBm; 4/3/2/1 barras. | `MeshConvoyStatusScreen.kt:42-52` | Umbrales absolutos de RSSI BLE. |
| Histéresis global | **SÍ EXISTE**: ventana 10 s, −85 dBm, mínimo 3 muestras. | `MeshConvoyStatusScreen.kt:67-89` | Evita degradar malla por lectura aislada. |
| Indicador visual | **SÍ EXISTE** (`RssiBarsIndicator`). | `MeshConvoyStatusScreen.kt:575`, `:605` | No es medidor SNR Mesh. |
| SNR / noise floor | **NO EXISTE**. | Búsqueda literal sin resultados en `src/main/java` | Meshtastic sí expone SNR; RBS no lo mide. |
| Preset LoRa / −115/−120/−126 dBm | **NO EXISTEN**. | Búsqueda literal sin resultados | No aplicar clasificación relativa Meshtastic. |
| Tendencia BLE −55 vs −70 dBm | **VÁLIDA solo como tendencia BLE**. | `ble_rx_diagnostic_20261124/analisis_prueba_c.txt:42`, `:48` | Mismo `ScanCallback`, mismo prefijo `0x5242`; no equivale a SNR ni a cambio LoRa. |

**Riesgo para Prueba D:** registrar RSSI como tendencia del enlace BLE; no convertirlo en “calidad Meshtastic” ni aplicar umbrales LoRa inexistentes.

---

## E) Convenciones de desarrollo

| Referencia | Estado en RBS | Archivo:línea | Diferencia |
|---|---|---|---|
| Invariantes | **SÍ EXISTEN**: no tocar GATT/cifrado/HeartbeatFrame/PTT, no inventar peers, no `amend`/`push`, no mezclar fases. | `docs/AGENTS.md:3-10` | RBS se rige por invariantes locales. |
| Comando canónico Android | **SÍ EXISTE**: `.\gradlew.bat :app:testStandardDebugUnitTest`. | `docs/AGENTS.md:11-15`; `.github/workflows/ci.yml:92` | No hay `allTests` ni `kmpSmokeCompile`. |
| Backend | **SÍ EXISTE**: `PG_TEST_URL=... npm test`, base aislada. | `docs/AGENTS.md:14`; `ci.yml:7-38` | CI separa PostgreSQL y Android. |
| Mapa | **SÍ EXISTE**: MapLibre 11.5.2, prohibido añadir Mapbox SDK externo. | `docs/AGENTS.md:15`; `android/gradle/libs.versions.toml:16`, `:55` | Convención propia. |
| Flavors | **SÍ EXISTEN**: `standard`, `uxTest`, `fieldTest`. | `android/app/build.gradle.kts:56-74` | No hay flavors `google`/`fdroid`. |
| `uxTestRelease` | **DESHABILITADO** deliberadamente. | `build.gradle.kts:232-238` | Restricción propia de RBS. |
| spotless / detekt / screenshot tests | **NO EXISTEN**. | Búsqueda literal sin resultados | Evidencia visual manual/adb, no test automatizado. |
| Commit reciente | **SÍ EXISTE**: `191ba7b`, UI-only, tests verdes, sin `amend`/`push`. | `protocolo_prueba_d.txt:3`, `:8` | No cierra diagnóstico BLE ni autoriza Commit 4. |

---

## H) Persistencia

| Referencia | Estado en RBS | Archivo:línea | Diferencia |
|---|---|---|---|
| SharedPreferences | **SÍ EXISTEN**: sesión/perfil/idioma/notificaciones/caché. | `core/util/LocaleHelper.kt:31-32`; `feature/profile/ProfileScreen.kt:119-121`, `:1123`; `feature/auth/ProfileRepository.kt:36-60` | RBS mezcla APIs; Meshtastic usa DataStore/prefs con otro modelo. |
| Claves de perfil/visibilidad | **SÍ EXISTEN**: `user_id`, `user_email`, `user_display_name`, `profile_visibility`, `motorcycle_visibility`, `current_club_id`. | `ProfileRepository.kt:38-60` | No son configuración Mesh. |
| Idioma | **SÍ EXISTE**: `rbs_settings_prefs` → `selected_language`. | `LocaleHelper.kt:31-32` | Persiste a reinicio. |
| Notificaciones | **SÍ EXISTE**: `rbs_settings_prefs` → `notifications_enabled`. | `ProfileScreen.kt:119-121`, `:1123` | Persiste a reinicio. |
| Sesión segura | **SÍ EXISTE**: `rbs_encrypted_session_store`, refresh token AES-256-GCM con Android Keystore. | `core/network/SecureTokenStore.kt:48` | No es sesión de radio Mesh. |
| FCM token | **SÍ EXISTE**: `rbs_fcm_prefs`. | `core/network/RutaBikerMessagingService.kt:45` | Push backend, no malla. |
| DataStore | **SÍ EXISTE**: `rbs_club_profile_cache`, claves `profile_version_$groupId` y `profile_json_$groupId` (verificado). | `core/clubroutes/ClubProfileStore.kt:13-14`, `:31-32` | El inventario T08 que decía “sin DataStore” queda desactualizado. |
| Room / SQLite | **SÍ EXISTE**: `ruta_biker_sync.db`, `@Database(version = 6)` (verificado). | `core/gamification/AppDatabase.kt:25-37`, `:83-91` | No es FTS5 ni base de configuración de firmware. |
| Migraciones | **SÍ EXISTEN**: `3→4`, `4→5`, `5→6` (verificado). | `AppDatabase.kt:50-81`, `:90` | No hay migración Meshtastic. |
| Caché de ubicación | **SÍ EXISTE**: `rbs_geo_cache`. | `LiveMapScreen.kt:735`; `RideService.kt:1675-1680` | Persiste último fix útil; no es waypoint compartido. |
| PMTiles / corredores | **SÍ EXISTEN** en `filesDir/corridors`. | `feature/routes/CorridorOfflineManager.kt:143-154`; `.gitignore:48-49` | Caché de mapa offline. |
| Logs/evidencia | **SÍ EXISTE** exportación ZIP en `cacheDir/exports`. | `core/debug/AppLogExporter.kt:81-99`; `docs/evidence/ble_rx_diagnostic_20261124/` | Evidencia fechada; no sustituye captura en vivo. |
| Backup rules | **SÍ EXISTEN**, exclusiones quirúrgicas. | `res/xml/backup_rules.xml:5-12`; `data_extraction_rules.xml:5-12` | No excluir dominios completos. |
| Credenciales backend | **SÍ EXISTEN como variables de entorno**: `GOOGLE_APPLICATION_CREDENTIALS`; `service_account.json` ignorado. | `backend/src/lib/fcm.ts:23-34`; `.gitignore:22-31`; `docs/HISTORY_NOTE.md:830` | No exponer valores sensibles ni commitear claves. |
| Firestore | **NO EXISTE**. | Búsqueda literal sin resultados en `src/main/java` | Backend RBS usa Fastify/PostgreSQL. |
| `rideId` persistente | **NO es persistido como preferencia**; se inyecta en build en debug. | `build.gradle.kts:182-200`; `core/mesh/PilotRideConfig.kt:18-22` | Release deja `PILOT_RIDE_ID` vacío (`:206`). |
| Estado volátil | **NO sobrevive a reinicio**: peers BLE, muestras RSSI, selección de mapa y rodada en curso. | `MeshConvoyStatusScreen.kt:41-89`; `RideService.kt:177-181`, `:1713-1714` | Reiniciar app no restaura la malla. |

**Implicaciones para Prueba D:** (1) reinyectar `43a2efba-8f15-46d7-9d88-4eb85655015d` en cada rebuild; (2) registrar nuevo SHA-256 antes/después, sin reutilizar `86E61825...`; (3) no usar backup/restauración como explicación de pérdida de peers; (4) no exponer tokens, `service_account.json` ni credenciales FCM en el acta.

---

## I) Base de código / sistema de compilación

| Referencia | Estado en RBS | Archivo:línea | Diferencia |
|---|---|---|---|
| Módulos Gradle | **UNO SOLO**: `:app`. | `android/settings.gradle.kts:15-16` | Meshtastic tiene múltiples módulos KMP. |
| Archivos Gradle | **SOLO TRES**: `settings.gradle.kts`, `android/build.gradle.kts`, `app/build.gradle.kts`. | — | No hay build-logic ni convention plugins propios. |
| Plugins | Android/Kotlin/Compose/Serialization/KSP/Google Services. | `app/build.gradle.kts:4-11` | No hay plugin `meshtastic.kmp.feature`. |
| Paquetes reales | **`com.rutabikersync.app.*`**, con `core`, `feature`, `ui`. | `LiveMapScreen.kt:1`; `MeshConvoyStatusScreen.kt:1`; `GpxManager.kt:1`; `SosScreens.kt:1` | Directorios funcionales, no módulos Gradle. |
| Versiones clave | AGP 8.7.3, Kotlin 2.0.21, Compose BOM 2024.10.01, Room 2.6.1, DataStore 1.1.1, MapLibre 11.5.2. | `android/gradle/libs.versions.toml:2-16`, `:43-55` | Catálogo propio. |
| Java/Kotlin target | JVM 17. | `app/build.gradle.kts:218-226` | Android puro, no KMP. |
| Flavors | `standard`, `uxTest`, `fieldTest`. | `app/build.gradle.kts:56-74` | No `google`/`fdroid`. |
| CI | Backend + Android; comando `:app:testStandardDebugUnitTest`. | `.github/workflows/ci.yml:7-38`, `:92` | No matriz multiplataforma. |
| desktopApp / build-logic / specs / baselineprofile / screenshot-tests | **NO EXISTEN**. | Búsqueda de directorios sin resultados | No importar estructura Meshtastic. |
| KMP / commonMain / jvmMain / iosMain | **NO EXISTEN**. | Búsqueda de directorios sin resultados | RBS compila solo Android/JVM local. |
| `kmpSmokeCompile`, `allTests`, `koverXmlReport`, check-module-list/check-test-shards/check-doc-coverage | **NO EXISTEN**. | Búsqueda literal sin resultados | No citarlos como ejecutados. |
| Dokka / Kover / AboutLibraries / Koin | **NO EXISTEN**. | Búsqueda literal sin resultados | No hay tareas/DI Mesh. |

**Implicaciones para Prueba D:** (1) único comando válido `:app:testStandardDebugUnitTest`; (2) cualquier cambio de UI se compila como `standardDebug`; (3) no citar tareas Meshtastic inexistentes; (4) el `rideId` dependiente de build obliga a reconstruir y reverificar hash.

---

## J) Cómo añadir un módulo de funcionalidades (KMP)

| Referencia | Estado en RBS | Archivo:línea | Diferencia |
|---|---|---|---|
| `mkdir feature/.../{commonMain,...}` | **NO EXISTE**. Todas las fuentes en `android/app/src/main`. | Búsqueda de `commonMain/jvmMain/iosMain` sin resultados | No hay source sets KMP. |
| `alias(libs.plugins.meshtastic.kmp.feature)` | **NO EXISTE**. | `app/build.gradle.kts:4-11` | Plugin inexistente en RBS. |
| `include(":feature:my-feature")` | **NO EXISTE**. Solo `include(":app")`. | `android/settings.gradle.kts:15-16` | No hay módulos feature. |
| Features como paquetes | **SÍ EXISTEN**: `livemap`, `mesh`, `routes`, `sos`, `profile`, `auth`, `groups`, `rides`, `voice`, `vault`, `badges`, `qr`. | `LiveMapScreen.kt:1`; `MeshConvoyStatusScreen.kt:1`; `GpxManager.kt:1`; `SosScreens.kt:1` | Paquetes dentro de `:app`, no módulos. |
| Koin / `@Module` / `@ComponentScan` | **NO EXISTEN**. | Búsqueda literal sin resultados | No hay DI multiplataforma. |
| DI real | **MANUAL**. `AuthViewModel.provideFactory(...)`; `LiveMapViewModel` sin factory DI. | `MainActivity.kt:78`; `AuthViewModel.kt:23-26`; `LiveMapViewModel.kt:726` | ViewModels construidos por código Android. |
| `Routes.kt`, `NavigationConfig.kt`, `allRouteInstances` | **NO EXISTEN**. | Búsqueda literal sin resultados | No hay grafo Navigation 3 serializable. |
| Tests | **JVM en `src/test`**. | `android/app/src/test/java/...` | No hay `commonTest`, `allTests` ni shards. |
| `ALL_MODULES_FULL` / check-module-list | **NO EXISTEN**. | Búsqueda literal sin resultados | No hay lista central de módulos. |

**Conclusión:** la guía **NO se puede aplicar tal cual** a RBS. Convertir un paquete en módulo KMP sería un cambio arquitectónico mayor, ajeno al diagnóstico BLE abierto y a la Prueba D; requeriría autorización explícita.

---

## K) Navegación y enlaces profundos

| Referencia | Estado en RBS | Archivo:línea | Diferencia |
|---|---|---|---|
| Modelo de pantallas | **Estado Compose propio**: `selectedTab`, `showDevPanel`, `showLiveMapPreview`, `isFullscreenCockpit`. | `ui/navigation/MainAppScaffold.kt:163`, `:177-179`, `:194-199`, `:208-215` | No es Navigation 3 ni back stack tipado. |
| Cambio de pantalla | **Por `when(selectedTab)`** y lambdas `onTabSelected`. | `MainAppScaffold.kt:194-199`, `:215-218` | No hay `NavKey`/`NavBackStack`. |
| Back | **No hay back stack serializable**. | Búsqueda sin resultados de `NavHost`, `NavController`, `NavBackStack`, `entryProvider` | Navegación por estado, no grafo Navigation 3. |
| `DeepLinkRouter`, `UriDeepLinkMatcher`, `allRouteInstances` | **NO EXISTEN**. | Búsqueda literal sin resultados | No hay router de deep links Meshtastic. |
| Esquema propio | **SÍ EXISTE parcialmente**: `rbs://` para invitaciones QR (verificado). | `AndroidManifest.xml:67-73` (`<data android:scheme="rbs" />`) | No es `meshtastic://` ni App Link con `autoVerify`. |
| Manejo de URI | **SÍ EXISTE** en `MainActivity.handleDeepLink` (verificado): `rbs://ptt` y `rbs://debug/emit-multihop`, con `action=start|stop` y `?ttl=`. | `MainActivity.kt:62`, `:185`, `:216-239` | No abre rutas de nodos/mapa. |
| Extras de arranque | **SÍ EXISTEN**: `START_RIDE_PREVIEW`, `START_MESH_MONITOR`, `START_CLUB_TAB`. | `MainActivity.kt:46-55` | Arranque por extras, no URI navegable. |
| `android:autoVerify` / `pathPrefix` | **NO EXISTEN** para esquema web propio. | `AndroidManifest.xml:62-73` | No hay App Links. |
| `adb shell am start` en evidencia | **NO SE ENCONTRÓ**. Sí hay `uiautomator`, `logcat`, `dumpsys`. | `capture_diagnostico.ps1:61`; `protocolo_prueba_d.txt:9` | No usar deep links inexistentes para abrir monitor/mapa. |

**Implicaciones para Prueba D:** (1) para llegar al monitor hay que tocar la UI, no abrir una URI; (2) se puede automatizar con `adb logcat`, `uiautomator dump` y `screencap`; (3) no importar Navigation 3 ni añadir intent filters sin autorización; (4) el `rideId` se fija en build, no por URI.

---

## L) Transporte (BLE / USB / TCP)

| Referencia | Estado en RBS | Archivo:línea | Diferencia |
|---|---|---|---|
| `RadioTransport` / `RadioInterfaceService` | **NO EXISTEN**. | Búsqueda literal sin resultados | Meshtastic abstrae radio BLE/USB/TCP; RBS no. |
| Transporte real | **BLE advertising entre teléfonos**. | `core/transport/BleAdvTransport.kt:37-51`, `:601-604`, `:806-815` | No es `BleRadioTransport` GATT a nodo LoRa. |
| Manufacturer ID | **SÍ EXISTE**: `0x5242` (verificado). | `BleAdvTransport.kt:604`, `:809`, `:846`; `BleFragmentationCodec.kt:7`, `:27`, `:42` | Propio RBS, no company ID Meshtastic. |
| Fragmentación | **SÍ EXISTE**: `FragmentRxRaw` y `FragmentReassembled`. | `BleAdvTransport.kt:791-814`; `BleFragmentationCodec.kt:34-75` | Capa de advertising, no protobuf Mesh. |
| Modos BLE | **SÍ EXISTEN**: `LEGACY_1M`, `EXTENDED_1M`, `EXTENDED_CODED_PHY`. | `BleAdvTransport.kt:74-83`, `:175-193` | Selección de PHY/advertising, no preset LoRa. |
| Perfiles de ráfaga | **SÍ EXISTEN**: POSITION y VOICE con bursts/repeats propios. | `BleAdvTransport.kt:96-128`, `:535-558` | No son perfiles de módem LoRa. |
| GATT | **SÍ EXISTE SOLO para voz PTT** (verificado). | `core/transport/GattVoiceTransport.kt:41-52`, `:108-113`; `VoiceStreamTransport.kt:3-12` | El canal de heartbeats sigue siendo advertising; GATT no sustituye malla. |
| Kable / BLE primitives Mesh | **NO EXISTEN**. | Búsqueda literal sin resultados | No hay stack Kable Meshtastic. |
| USB serial | **NO EXISTE**. | Búsqueda de `usb-serial-for-android`, `jSerialComm`, VID/PID sin resultados | No hay transporte serial ni tabla de dispositivos. |
| TCP / mDNS / puerto 4403 | **NO EXISTE**. | Búsqueda de `NsdManager`, `JmDNS`, `_meshtastic._tcp`, `4403` sin resultados | No hay `meshtasticd` ni TCP Mesh. |
| Prefijos `!/s/t/m/r/n` | **NO EXISTEN**. | Búsqueda literal sin resultados | No hay direcciones de transporte Meshtastic. |
| `ConnectionState` / handshake radio | **NO EXISTEN**. | Solo `onConnectionStateChange` de GATT de voz en `GattVoiceTransport.kt:461`, `:603` | No hay `MeshConnectionManager` ni handshake de radio. |
| Identidad/estado real | `shortId`, `rideId`, `rideSecretKey`, heartbeats y `PeerPresencePolicy`. | `MeshRelayEngine.kt:57`, `:46-54`, `:1715-1716`; `PeerPresencePolicy.kt:11-39` | No es dirección de transporte Mesh. |
| `RBS_PILOT_RIDE_ID` | **Build-time**, no dirección de transporte. | `build.gradle.kts:182-200`; `PilotRideConfig.kt:18-22` | No equivale a prefijo `!`. |
| `SESSION_TIMEOUT_MS` | **INTACTO**: `10_000L`; fragmento máximo 24 B de manufacturer data (verificado). | `BleFragmentationCodec.kt:25-32`, `:96`; `protocolo_prueba_d.txt:81` | No negociar MTU para advertising; MTU grande es solo GATT de voz. |

**Implicaciones para Prueba D:** (1) “BLE principal, sin fallback Internet” significa advertising entre móviles, no GATT a nodo LoRa; (2) apagar Wi-Fi no corta un transporte TCP inexistente; (3) el filtro debe buscar `BleAdvTransport`, `MeshRelayEngine`, `HeartbeatRx`, `FragmentRxRaw` y `FragmentReassembled`, no `RadioTransport`; (4) la caída de `FragmentReassembled` en REDMI se documenta como problema de entrega del `ScanCallback`/RF, hipótesis no probada, sin atribuirla a MTU/reconexión GATT; (5) no tocar GATT, cifrado, `HeartbeatFrame`, PTT, SOS ni transporte.

---

## M) Hardware / dispositivos soportados

| Referencia | Estado en RBS | Archivo:línea | Diferencia |
|---|---|---|---|
| Placas LoRa / SX126x / LR11xx / SX127x | **NO EXISTEN**. | Búsqueda sin resultados en `docs` y `src/main` | RBS no declara radio LoRa. |
| MCU nRF52 / ESP32 / RP2040 | **NO EXISTEN**. Única mención: “Ninguna (Chip BLE del móvil)” frente a radio externa. | `docs/BLE_MESH_ARCHITECTURE_HITO_0.md:72` | No hay firmware embebido. |
| `meshtasticd` | **NO EXISTE**. | Búsqueda sin resultados | No hay daemon Linux/macOS Mesh. |
| Hardware real | **Teléfonos Android con la app instalada**. | `ble_rx_diagnostic_20261124/README.md:22-25`; `prueba_a_instalacion.txt:6-19` | El “nodo” es el smartphone. |
| TECNO | Serial ADB `098813734B105395`; UID `b5d0228d-8ab9-49fd-9cc7-efa452a484f2`; rol líder; shortId `26079`; PID real `29694`. | `README.md:22-25`; `protocolo_prueba_d.txt:14` | Identidad de rodada RBS, no firmware. |
| REDMI | Serial ADB `b2c398bb`; UID `e54bb490-754a-4aa6-9b4c-8b7b043e9dff`; rol miembro; shortId `26216`; PID `17359` (B) / `25070` (post-reboot C). | `README.md:22-25`, `:109`; `protocolo_prueba_d.txt:14` | No exponer credenciales; UIDs son identidad de prueba documentada. |
| Grupo / rodada | Grupo `e3988eba-26e8-425a-80ac-2a65aeda8484`; rodada `43a2efba-8f15-46d7-9d88-4eb85655015d`. | `protocolo_prueba_d.txt:6` | Rodada oficial, no canal Mesh. |
| Bluetooth del teléfono | **Capacidades BLE resueltas en ejecución**. | `BleAdvTransport.kt:159-193` | LEGACY/EXTENDED/CODED dependen del stack del móvil. |
| GPS del teléfono | **SÍ EXISTE**: policy de fix fresco/precisión. | `core/mesh/LocalGpsPositionPolicy.kt:8-28`; `LiveMapScreen.kt:804-886` | No es GPS add-on de placa LoRa. |
| Android / fabricante | minSdk 26, targetSdk 35; evidencia de capa Xiaomi/MIUI. | `prueba_a_instalacion.txt:7`, `:14`; `README.md:109`, `:120` | Versión exacta debe tomarse del dispositivo en Prueba D. |
| Throttling MIUI | **HIPÓTESIS NO PROBADA**. | `README.md:120`, `:139`; `analisis_prueba_c.txt:94` | No afirmar causa vendor sin evidencia de stack Bluetooth/pantalla. |
| Catálogo VID/PID / DeviceHardwareEntity | **NO EXISTE**. | Búsqueda sin resultados | No hay matriz de compatibilidad Mesh. |
| Etiqueta observable | **`Piloto #shortId` / alias**. | `MeshConvoyStatusScreen.kt:533`, `:660` | No es node number de firmware. |

**Implicaciones para Prueba D:** (1) no aplicar tablas de compatibilidad Meshtastic; la variable es el stack Bluetooth del teléfono; (2) registrar modelo, versión de Android, PHY BLE soportado y estado de Wi-Fi; (3) mantener identidad como `Piloto #26079` / `#26216`, alias y UID documentado; (4) la hipótesis MIUI/HyperOS permanece abierta y no autoriza cambios de código.

---

## F) Resumen ejecutivo

- RBS **no es una implementación Meshtastic**: usa BLE advertising entre teléfonos, Room/DataStore/SharedPreferences, MapLibre y navegación por estado.
- **A)** El mapa existe con MapLibre; los “waypoints” son GPX/polilínea, no compartidos por malla. No hay clustering, AR, Site Planner ni filtros Mesh.
- **B)** Las unidades imperiales son solo strings; el stack real es m/km y km/h con `Locale.US`.
- **C)** Perfil, visibilidad, `shortId`, roles de convoy y modos BLE son propios. No hay región LoRa, MQTT, presets ni roles firmware.
- **D)** El medidor es RSSI BLE absoluto con histéresis; no hay SNR, noise floor ni umbrales LoRa.
- **E)** RBS se sostiene con invariantes, flavors propios y `:app:testStandardDebugUnitTest`; no tiene spotless/detekt/screenshot tests Mesh.
- **H)** La persistencia es mixta: SharedPreferences, DataStore, Room/SQLite, PMTiles y secretos protegidos. `rideId` no es persistente: se inyecta en build debug.
- **I)** El build es un único módulo `:app`; no existen KMP, desktop, convention plugins, `allTests`/`kmpSmokeCompile`, flavors `google`/`fdroid` ni Koin.
- **J)** La guía de módulos KMP no aplica: los features son paquetes dentro de `:app`.
- **K)** La navegación es por estado Compose con un esquema `rbs://` limitado a PTT/debug; no hay Navigation 3 ni deep links Mesh.
- **L)** El transporte es `BleAdvTransport` con `0x5242` y fragmentación; GATT existe solo para voz PTT. No hay USB, TCP, mDNS ni `RadioTransport`.
- **M)** El hardware son dos teléfonos Android reales; no hay firmware LoRa, placas ni `meshtasticd`.
- El commit `191ba7b` es UI-only; el diagnóstico BLE sigue abierto y Fase 1 no validada (`protocolo_prueba_d.txt:2-3`).

---

## G) Implicaciones para Prueba D

1. **Rodada y build:** usar `43a2efba-8f15-46d7-9d88-4eb85655015d`, grupo `e3988eba-26e8-425a-80ac-2a65aeda8484`; reinyectar `RBS_PILOT_RIDE_ID` en cada rebuild y registrar SHA-256 antes/después.
2. **Captura correcta:** filtrar `BleAdvTransport`, `MeshRelayEngine`, `HeartbeatRx`, `FragmentRxRaw`, `FragmentReassembled`, `PeerPresencePolicy` y HUD; no filtrar `RadioTransport`, SNR ni MQTT.
3. **Métrica válida:** comparar sesiones completas frente a sesiones esperadas, no `FragmentReassembled / FragmentRxRaw`; una sesión de posición tiene 4 fragmentos.
4. **Movimiento real:** la evidencia previa solo cubre TECNO→REDMI a 8–9 km/h y no cierra la Fase 1; falta captura simultánea y válida en ambos sentidos.
5. **Pérdida/recuperación:** documentar caída y reenganche con heartbeats/anunciadores, no solo conteo de HUD.
6. **Sin Internet:** el apagado de Wi-Fi ya fue probado con BLE puro; no reinterpretarlo como corte de TCP.
7. **SOS controlado:** en zona cerrada o con acompañante, sin manipulación del conductor; no implica cambios de protocolo.
8. **UI:** verificar que la insignia del monitor coincide con `PeerPresenceState` tras `191ba7b`, sin ampliar el commit ni tocar GATT/cifrado.
9. **Dispositivos:** registrar modelo, Android, capacidades BLE/PHY, Wi-Fi, serial ADB, UID, shortId y PID real; mantener hipótesis MIUI como no probada.
10. **Comandos/tests:** usar `.\gradlew.bat :app:testStandardDebugUnitTest`, `adb logcat` en vivo, `uiautomator dump`, `screencap`/`dumpsys` y `sha256sum` sobre `pm path`; no citar checks Meshtastic ni deep links inexistentes.
11. **Alcance:** no importar región LoRa, MQTT, presets, roles firmware, Navigation 3, módulos KMP ni intent filters; no modificar GATT, cifrado, `HeartbeatFrame`, PTT, SOS, transporte, `PeerPresencePolicy` ni `SESSION_TIMEOUT_MS` sin autorización explícita.

**Cierre:** esta comparación no modifica el APK de referencia, no autoriza Commit 4 y no cambia los protocolos de captura acordados. Fase 1 continúa NO validada.
