# Análisis de `bitchat-android` y Plan de Adaptación para Ruta Biker Sync

**Fecha:** 2026-11-24
**Fuente analizada:** `C:\Users\ozmar\Downloads\bitchat-android-main (1)\bitchat-android-main`
**Licencia de origen:** GPLv3 confirmada en `LICENSE.md:1-4`. **No se copió código.** Este documento solo extrae patrones arquitectónicos e ideas de ingeniería para un diseño limpio e independiente en Ruta Biker Sync (RBS).
**Restricciones respetadas:** no se modificó ningún archivo de código de RBS; se respetan las invariantes de `docs/AGENTS.md` (sin tocar GATT de voz, crypto ChaCha20/Ed25519, `HeartbeatFrame`, PTT ni liderazgo sin autorización).
**Estado:** solo análisis. Sin commit, sin push. La verificación en hardware de los heartbeats GATT de `0c9e25a` sigue **pendiente**; aquí no se afirma ningún resultado de campo nuevo.

---

## TAREA 1 — Inventario de la arquitectura de `bitchat-android`

### 1.1 Archivos y carpetas principales

Base: `app/src/main/java/com/bitchat/android/`.

| Carpeta / archivo | Responsabilidad |
|---|---|
| `mesh/MeshCore.kt` | Coordinador de la capa malla: une transporte, `EncryptionService`, `PeerManager`, `FragmentManager`, `GossipSyncManager` y coordina anuncios/enrutado (`MeshCore.kt:800-846`, `:1019-1066`). |
| `mesh/MeshService.kt`, `mesh/MeshTransport.kt` | API transport-agnóstica para UI/routing y contrato de broadcast / envío a peer / envío a enlace (`MeshService.kt:8-64`, `MeshTransport.kt:9-35`). |
| `mesh/BluetoothMeshService.kt`, `mesh/UnifiedMeshService.kt` | Fachada BLE y unificación BLE + Wi-Fi Aware. BLE es fuente canónica de broadcast cuando está activo (`UnifiedMeshService.kt:21-27`). |
| `mesh/BluetoothConnectionManager.kt`, `BluetoothGattClientManager.kt`, `BluetoothGattServerManager.kt`, `BluetoothPacketBroadcaster.kt` | Cliente/servidor GATT, scan con rate-limit y watchdog, MTU 517, CCCD, y emisión por conexiones (`BluetoothGattClientManager.kt:185-278`, `:465-607`; `BluetoothGattServerManager.kt:358-446`). |
| `mesh/PacketRelayManager.kt`, `mesh/PacketProcessor.kt` | Decisión de reenvío multi-salto, source-routing, TTL, clasificación de tráfico y serialización por peer (`PacketRelayManager.kt:36-115`; `PacketProcessor.kt:23-28`, `:119-173`). |
| `mesh/PowerManager.kt` (`PowerProfileResolver`) | Perfiles `PERFORMANCE`/`BALANCED`/`POWER_SAVER`/`ULTRA_LOW_POWER`, duty cycle de scan, TX/RSSI e intervalos de advertising (`PowerManager.kt:28-77`, `:187-236`, `:315-345`). |
| `mesh/PeerManager.kt`, `PeerFingerprintManager.kt`, `DirectLinkAnnouncementPolicy.kt` | Registro de peers, RSSI, stale de 180 s, huellas y política de vecindad directa solo con `ANNOUNCE` de TTL máximo (`PeerManager.kt:83-107`; `DirectLinkAnnouncementPolicy.kt:5-25`). |
| `mesh/FragmentManager.kt`, `mesh/FragmentingPacketSender.kt` | Fragmentación (umbral 512 B, fragmento máx. 469 B, cabecera 13 B, timeout 30 s) y reensamblado (`AppConstants.kt:37-46`; `FragmentManager.kt:22-29`, `:75-121`). |
| `protocol/BinaryProtocol.kt` | Wire format v1 (cabecera 14 B) / v2 (16 B), flags `HAS_RECIPIENT`, `HAS_SIGNATURE`, `IS_COMPRESSED`, `HAS_ROUTE`, compresión DEFLATE y firma estable ante TTL (`BinaryProtocol.kt:59-90`, `:112-132`, `:213-218`). |
| `services/MessageRouter.kt` | Enrutador por mensaje MESH / NOSTR / QUEUED / DROPPED con `outbox`, reintentos y backoff de handshake (`MessageRouter.kt:19-32`, `:119-152`, `:248-268`). |
| `services/SeenMessageStore.kt`, `services/IncomingMessageAdmission.kt` | IDs ya entregados/leídos (tope 10 000) y admisión deduplicada de privados (`SeenMessageStore.kt:10-22`; `IncomingMessageAdmission.kt:7-14`). |
| `services/meshgraph/MeshGraphService.kt`, `RoutePlanner.kt`, `GossipTLV.kt` | Grafo de topología, aristas confirmadas por ambos extremos y Dijkstra unitario para source-routing (`MeshGraphService.kt:90-116`; `RoutePlanner.kt:6-29`). |
| `sync/GossipSyncManager.kt`, `PacketIdUtil.kt`, `GCSFilter` | Sincronización periódica con filtro GCS de IDs vistos y respuesta solo con lo faltante (`GossipSyncManager.kt:45-49`, `:111-149`, `:151-215`). |
| `noise/` (`NoiseSession.kt`, `NoiseSessionManager.kt`, `NoiseEncryptionService.kt`, `NoisePeerIdentity.kt`, `southernstorm/`) | Noise XX sobre X25519 + ChaCha20-Poly1305, sesiones, anti-replay y binding de identidad. |
| `nostr/` (`NostrTransport.kt`, `NostrRelayManager.kt`, `NostrEventDeduplicator.kt`, `NostrPendingEventQueue.kt`, `RelayReconnectPolicy.kt`) | Transporte remoto por relays WebSocket, gift wraps NIP-17, cola por relay y backoff exponencial hasta 300 s. |
| `wifi-aware/`, `service/TransportBridgeService.kt` | Transporte local adicional y puente BLE↔Wi-Fi con dedup LRU de 4096 y TTL 5 min (`TransportBridgeService.kt:22-23`, `:203-225`). |
| `service/MeshForegroundService.kt`, `service/MeshServicePreferences.kt` | Ciclo de vida foreground; promoción a primer plano **antes** de crear transportes (`MeshForegroundService.kt:200-225`). |
| `spam/SpamFilter.kt`, `util/AppConstants.kt` | Anti-spam por cubetas y constantes de TTL, timeouts, outbox y perfiles de energía. |

### 1.2 Estructura de la malla: descubrimiento, enrutamiento, TTL y dedup

**Descubrimiento.** El advertising BLE publica el UUID de servicio y los **primeros 8 bytes del peerID** en el *scan response*, para deduplicar dispositivos aunque rote la MAC (`BluetoothGattServerManager.kt:358-446`, `:461-494`). El payload de malla **no viaja en el advertisement**: va por escrituras/notificaciones GATT (`BluetoothGattServerManager.kt:389-407`; `BluetoothPacketBroadcaster.kt:176-205`). El scanner filtra por UUID, aplica umbral RSSI y límites de conexión, negocia MTU 517 y activa notificaciones vía CCCD (`BluetoothGattClientManager.kt:185-278`, `:375-459`, `:465-607`). **NO ENCONTRADO:** advertisements que transporten identidad completa o payload de malla.

Tras conectar, `MeshCore.sendBroadcastAnnounce()` emite un `ANNOUNCE` firmado con TLVs de nickname, clave Noise, clave Ed25519, capacidades y hasta 10 vecinos directos (`MeshCore.kt:800-846`; `IdentityAnnouncement.kt:11-26`; `GossipTLV.kt:5-24`). Solo un `ANNOUNCE` con TTL máximo cuenta como prueba de vecindad directa (`DirectLinkAnnouncementPolicy.kt:5-25`). La gracia ante desconexión es de 10 s antes de borrar peer y sesión (`BluetoothMeshService.kt:660-721`).

**Enrutamiento.** Conviven flooding (destinatario nulo o `0xFF…FF`) y source-routing con campo `route` de IDs de 8 bytes en v2 (`BinaryProtocol.kt:34-36`, `:76-89`). `RoutePlanner` usa Dijkstra unitario **solo sobre aristas confirmadas por ambos extremos**; si no hay camino, el emisor cae a flooding (`RoutePlanner.kt:6-29`, `:41-67`; `MeshGraphService.kt:90-116`). En recepción, `PacketRelayManager` valida destinatario, TTL y saltos duplicados; si estamos en `route`, envía al siguiente salto y, si falla, degrada a broadcast (`PacketRelayManager.kt:36-115`; test `PacketRelayManagerTest.kt:59-114`). **NO ENCONTRADO:** RSSI o calidad de enlace alimentando el cálculo de rutas; el RSSI solo filtra conexiones entrantes.

**TTL y deduplicación.** TTL por defecto = 7 saltos; TTL de sincronización = 0 (solo vecinos) (`AppConstants.kt:9-11`). `PacketRelayManager` descarta TTL 0, decrementa y reenvía; para voz con >6 peers limita TTL a 5 y aplica jitter 8–26 ms (`PacketRelayManager.kt:58-74`). Probabilidad de flooding: siempre con TTL ≥ 4 o redes ≤ 3; 1.0 hasta 10 peers, 0.85 hasta 30, 0.70 hasta 50, 0.55 hasta 100 y 0.40 por encima (`PacketRelayManager.kt:142-168`). La firma es invariante al TTL porque se recodifica con firma nula y TTL 0, preservando los bytes comprimidos originales (`BinaryProtocol.kt:38-57`, `:112-132`). `SecurityManager` dedup por ID = SHA-256 de `tipo|sender|timestamp|payload` truncado a 16 B, ventana de 300 s, tope 10 000 IDs, y **solo registra paquetes autenticados** (`PacketIdUtil.kt:6-25`; `SecurityManager.kt:48-106`; `AppConstants.kt:48-54`). **NO ENCONTRADO:** TTL temporal por paquete; el único TTL de malla es por saltos.

**Store-and-forward.** Existe como gossip acotado: `GossipSyncManager` guarda broadcast en `LinkedHashMap` acotado y anuncios “último por peer”, emite `REQUEST_SYNC` cada 30 s con TTL 0, y responde solo con lo faltante, anuncios primero y 20 ms de espaciado (`GossipSyncManager.kt:45-49`, `:55-77`, `:151-215`; `GossipSyncLoadTest.kt:16-85`). El `outbox` de `MessageRouter` retiene hasta 100 privados por conversación durante 24 h con tick cada 2 s y drenado al reaparecer peer/sesión (`MessageRouter.kt:83-96`, `:270-341`; `MessageRouterTest.kt:75-159`). **NO ENCONTRADO:** buzón clásico de terceros / *friend node* para peers offline (búsqueda de `storeAndForward`, `friendNode`, `mailbox`, `offlineRelay` sin coincidencias). Esa capacidad **sí existe en RBS** (`FriendNodeBuffer.kt:7-19`).

**Formato binario y duty cycling.** Cabecera 14/16 B, `senderID` 8 B, `recipientID` opcional 8 B, firma 64 B, compresión DEFLATE solo >100 B si beneficia, y padding (`BinaryProtocol.kt:59-90`, `:238-259`, `:358-393`). `PowerManager` resuelve perfil con batería/carga/foreground/peers directos; scan continuo con carga, 8 s ON/2 s OFF en balanceado, 2/28 en ahorro, 1/29 en ultra bajo y 1/59 en fondo sin peers; el watchdog se desactiva en ventanas OFF (`PowerManager.kt:285-345`; `BluetoothGattClientManager.kt:624-653`). **NO ENCONTRADO:** duty cycling activo del advertising GATT (solo cambia `AdvertiseSettings` y se reinicia ante fallos).

### 1.3 Doble transporte BLE + Nostr

**Matiz verificado:** NO ENCONTRADO un conmutador global “online/offline” que apague BLE cuando hay Nostr. La decisión es **por mensaje y tipo de tráfico** (`MessageRouter.kt:19-32`: `MESH`, `NOSTR`, `QUEUED`, `DROPPED`).

- **Privados (`MessageRouter.kt:119-152`):** alias geohash → Nostr directo; peer con sesión Noise establecida → MESH; sin sesión pero con mapeo Nostr usable → NOSTR; sin ninguno → `outbox` con handshake BLE inmediato si el peer está conectado. La compuerta Nostr es **favorito mutuo con pubkey conocida** (`MessageRouter.kt:343-359`), no solo Internet.
- **Receipts/ACK/favoritos:** misma prioridad malla → Nostr (`MessageRouter.kt:154-195`). Nostr publica *gift wraps* NIP-17 y exige `peerID` BLE persistido en favoritos (`nostr/NostrTransport.kt:52-115`).
- **Simultaneidad local:** `UnifiedMeshService.kt:21-27`, `:97-117`, `:228-233` usa BLE **y** Wi-Fi Aware a la vez para broadcast/announce; para privados prioriza BLE con sesión > Wi-Fi con sesión > BLE conectado > Wi-Fi. El puente BLE↔Wi-Fi está en `service/TransportBridgeService.kt:13-23`.
- **Redundancia y fallos:** dedup BLE↔Wi-Fi con LRU 4096/TTL 5 min (`TransportBridgeService.kt:203-225`); dedup Nostr con LRU 10 000 (`NostrEventDeduplicator.kt:20-25`); admisión de privados dedup por `messageID` (`IncomingMessageAdmission.kt:7-14`). Nostr encola por relay y drena al abrir socket (`NostrRelayManager.kt:497-526`, `:1203-1231`); BLE deshabilitado deriva a Wi-Fi Aware. Backoff Nostr 1 s → tope 300 s (`RelayReconnectPolicy.kt:7-44`); handshake del router 5/15/30/60 s (`MessageRouter.kt:248-268`). **NO ENCONTRADO:** tabla de dedup compartida BLE/Nostr, orden global entre ambos ni ACK cross-transport.

### 1.4 Cifrado: Noise X25519 + ChaCha20-Poly1305

- **Patrón exacto:** `Noise_XX_25519_ChaChaPoly_SHA256` (`noise/NoiseSession.kt:24`; vector en `NoiseExternalVectorTest.kt:256`). Tokens `-> e`, `<- e, ee, s, es`, `-> s, se` en `noise/southernstorm/protocol/Pattern.java:157-172`. Tamaños declarados 32 / ~96 / 48 B (`NoiseSession.kt:30-33`).
- **Roles y claves:** el iniciador se fija al crear la sesión (`NoiseSession.kt:274-286`); el respondedor se crea al recibir el primer mensaje (`NoiseSessionManager.kt:200-242`). La clave estática X25519 de 32 B se persiste en `EncryptedSharedPreferences` y se inyecta en el `HandshakeState` (`NoiseEncryptionService.kt:85-116`; `identity/SecureIdentityStateManager.kt:53-69`; `NoiseSession.kt:242-258`).
- **AEAD:** ChaCha20-Poly1305 con tag 16 B; trama `<nonce big-endian de 4 B><ciphertext+tag>` (`NoiseSession.kt:39-41`, `:465-487`). AD del transporte = `null`; AD del handshake = hash de transcripción `h` (`SymmetricState.java:207-241`), verificado por vector con AD manipulado (`NoiseExternalVectorTest.kt:122-171`). `setNonce` es API de prueba en la librería y advierte que retroceder el nonce rompe seguridad (`CipherState.java:152-161`); aquí se usa en producción.
- **Anti-replay:** ventana deslizante de 1024 bits / 128 B, marcada solo tras descifrado correcto (`NoiseSession.kt:40-41`, `:49-105`, `:551-554`). **NO ENCONTRADO:** tests de reenvío, saltos grandes de nonce ni agotamiento del contador.
- **Forward secrecy:** por handshake (`ee`/`es`/`se` antes de `split`, con destrucción del efímero, `NoiseSession.kt:409-417`). **NO ENCONTRADO: ratchet por mensaje**; claves de transporte fijas durante la sesión. Existen constantes de rekey (1 h / 10 000 mensajes, `NoiseSession.kt:26-28`) pero **NO ENCONTRADO un llamador periódico que ejecute `initiateRekey`**, y `messagesReceived` no se incrementa en la ruta de descifrado (`:161`, `:420`, `:593`, `:507-568`). No afirmar rotación automática efectiva.
- **Binding:** peer ID = 16 hex derivados de los primeros 8 B de `SHA-256(staticPublicKey)` (`NoisePeerIdentity.kt:8-28`), verificado antes de `split` y de exponer la sesión (`NoiseSession.kt:390-402`; `NoiseSessionManager.kt:252-262`). Una sesión estable no se desaloja hasta que el reemplazo prueba su clave (`NoiseSessionManager.kt:230-268`); el token de generación es el handshake hash. **NO ENCONTRADO:** prueba de posesión cruzada entre Ed25519 y Noise dentro del handshake.
- **Sesiones y grupos:** handshakes se barren cada 2 s con timeout 10 s; sesiones estables no expiran por tiempo y viven solo en memoria (`NoiseSessionManager.kt:53-78`, `:61-64`). Los canales de grupo **no usan Noise XX**: PBKDF2-HMAC-SHA256 (100 000 iteraciones, salt = nombre del canal) + AES-256-GCM, sin FS por mensaje ni binding por miembro (`NoiseChannelEncryption.kt:23-26`, `:88-141`); el paquete de intercambio de clave es JSON en claro (`:197-243`).
- **Limitaciones observadas:** AD nulo deja metadatos fuera del AEAD; no se valida punto de baja orden en la ruta del handshake (`HandshakeState.java:720-732`); `EncryptionService.sign()` devuelve firma vacía y `verify()` solo comprueba existencia de sesión (`crypto/EncryptionService.kt:233-248`). Refuerzan la decisión de **no portar Noise**.

---

## TAREA 2 — Las 5 ideas más valiosas para Ruta Biker Sync

Contexto RBS verificado: `MeshRelayEngine` ya tiene dedup por `(sender, sequence)`, TTL por saltos (`MAX_ALLOWED_TTL=5`), jitter 10–35 ms para texto/genérico y 5 ms fijo para SOS/SOS_ACK/ficha médica (`MeshRelayEngine.kt:117-122`, `:286`, `:696`, `:779`, `:837`, `:959`, `:1004`). `BleAdvTransport` tiene watchdog de silencio de 60 s **sin commitear** (`BleAdvTransport.kt:124-131`, `:403-424`) y `onScanFailed` solo incrementa contador y loguea (`:975-983`). `GattHeartbeatClient` escanea B1D2 sin manejar `onScanFailed` (`GattHeartbeatClient.kt:226-255`). `FriendNodeBuffer` ya es store-and-forward de terceros en RAM (256 KB, TTL 30 min, limpieza con ceros, `FriendNodeBuffer.kt:7-19`).

### Idea 1 — Auto-recuperación del escáner BLE (rate-limit + `onScanFailed` + `scanningDesired`)

- **Qué hace en bitchat:** `BluetoothGattClientManager.kt:190-209`, `:241-261`, `:302-369` distingue `scanningDesired` de `isCurrentlyScanning`, aplica rate-limit entre `startScan`, reintenta con backoff ante `onScanFailed` (incluido “too frequently” ~10 s), reutiliza la misma instancia de `ScanCallback` y tiene watchdog que se desactiva en ventanas OFF del duty cycle.
- **Por qué es valiosa:** ataca directamente el síntoma documentado de RX silencioso del REDMI; además el nuevo `GattHeartbeatClient` depende de su propio scan para encontrar al servidor B1D2. Si ese scan muere, no hay conexión GATT aunque la radio siga viva.
- **Adaptación:** en `BleAdvTransport.kt` añadir `lastScanStartEpochMs` (mínimo 5 s entre arranques), `scanningDesired` y manejo diferenciado de errores 1/2/3/5/6 con `stopScan(force)` + backoff 3–30 s; en `GattHeartbeatClient.kt` el mismo patrón en su `ScanCallback`. Exponer `scanRestartCount`/`lastScanFailure` en `MeshFieldReport` vía `RideService.kt` sin cambiar `HeartbeatFrame`.
- **Riesgo:** bajo. No toca payloads, MTU, crypto, voz ni umbrales T/G. Cuidado: no mezclar el watchdog ya modificado y sin commitear.
- **Esfuerzo:** 1 día.

### Idea 2 — Outbox saliente del emisor con drenado por presencia (`MessageRouter`, no friend node)

- **Qué hace en bitchat:** `MessageRouter.kt:83-96`, `:233-246`, `:270-341` retiene hasta 100 privados por conversación durante 24 h, con tick cada 2 s y drenado al aparecer peer/sesión; handshake con backoff 5/15/30/60 s.
- **Corrección importante:** en bitchat **NO ENCONTRADO** buzón de nodos amigos; el store-and-forward de terceros es una idea de RBS (`FriendNodeBuffer.kt`), no de bitchat. Lo trasladable es el **outbox del emisor**, no un friend node nuevo.
- **Por qué es valiosa:** cuando un peer entra en `STALE_GRACE` (caída RX temporal), hoy el mensaje táctico unicast del emisor no tiene reintento local; `FriendNodeBuffer` cubre al *retransmisor*, no al *origen*.
- **Adaptación:** cola RAM acotada en `MeshRelayEngine.kt`/`RideService.kt`, drenada en la transición a `ACTIVE` (`PEER_BACK`, 2 latidos, `PeerHealthMonitor.kt:8-18`), con espaciado ≤1 mensaje por 1–2 s y prioridad por debajo de `SOS` y `POSITION`; limpieza en `stopAllInternal`. Sin disco (R12).
- **Riesgo:** bajo-medio; ráfaga de drenado puede competir con `sendMutex` de `BleAdvTransport`. Mitigación: espaciado y prioridad.
- **Esfuerzo:** 1–2 días.

### Idea 3 — Relay probabilístico adaptativo (el jitter ya existe en RBS)

- **Qué hace en bitchat:** `PacketRelayManager.kt:142-168` reenvía siempre con TTL ≥ 4 o redes ≤ 3; baja probabilidad de 1.0 (≤10 peers) a 0.85 / 0.70 / 0.55 / 0.40 en redes mayores; para voz >6 peers limita TTL a 5 y aplica jitter 8–26 ms (`:58-74`).
- **Por qué es valiosa:** en convoyes de 10–25 motos, el flooding determinista de todos los nodos puede saturar 2.4 GHz y `sendMutex`. El aporte neto es la **probabilidad**, porque RBS **ya tiene jitter** 10–35 ms (texto) y 5 ms (críticos) en `MeshRelayEngine.kt:117-122`, `:959`, `:1004`.
- **Adaptación:** en `MeshRelayEngine.kt`, para `TYPE_TEXT_MSG`/`TYPE_CONTROL_SYNC` con `peers.size > 6`, aplicar probabilidad (ej. 0.80 en 7–15, 0.60 >15) reutilizando el jitter existente. `TYPE_SOS`, `TYPE_SOS_ACK` y ficha médica siempre 1.0. No aplicar a heartbeats GATT (son punto-a-punto).
- **Riesgo:** bajo; no cambia `MeshHeader`, `DeduplicationTable` ni firma. Debe verificarse que SOS nunca baje de 1.0.
- **Esfuerzo:** 1 día.

### Idea 4 — Sincronización Gossip ligera tras bache BLE

- **Qué hace en bitchat:** `GossipSyncManager.kt:55-77`, `:151-215` emite `REQUEST_SYNC` con TTL 0 cada 30 s, usa filtro GCS y responde solo con lo faltante, anuncios primero y 20 ms de espaciado.
- **Por qué es valiosa:** tras 2–5 min de RX degradado, el peer recupera lo nuevo pero no lo que se emitió durante el bache. RBS ya tiene `TYPE_CONTROL_SYNC = 0x5` (`MeshHeader.kt:42`) y claves de dedup, sin necesidad de portar GCS.
- **Adaptación:** resumen acotado en RAM de `dedupKey` de los últimos 5–10 min; disparar **un** `TYPE_CONTROL_SYNC` con TTL 0 en `PEER_BACK`, cooldown 60 s, nunca durante SOS/PTT; el vecino responde solo con mensajes recientes en RAM. Sin nuevo wire format ni cambios crypto.
- **Riesgo:** medio; consume airtime de advertising. Cooldown estricto y TTL 0 (nunca multi-salto).
- **Esfuerzo:** 2–3 días.

### Idea 5 — Perfiles de energía adaptativos (solo fuera de rodada activa)

- **Qué hace en bitchat:** `PowerManager.kt:285-345` combina batería, carga, foreground y peers directos; scan continuo con carga, 8/2, 2/28, 1/29, 1/59; umbral RSSI −95…−65 dBm e intervalos de advertising 30…300 s. Watchdog desactivado en OFF.
- **Por qué es valiosa:** una rodada dura horas; hoy `BleAdvTransport` corre siempre `SCAN_MODE_LOW_LATENCY` y `TX_POWER_HIGH` (`BleAdvTransport.kt:349`, `:504`, `:532`).
- **Adaptación:** política pura `MeshPowerPolicy` en `core/power/`, testeable en JVM, aplicada en `BleAdvTransport.kt`/`RideService.kt` **solo** en pre-rodada sin peers o batería <15 % sin carga. En rodada activa con peers se mantiene `LOW_LATENCY` sin duty cycle (evitar agravar throttling MIUI/HyperOS).
- **Riesgo:** medio-alto si se activa durante la rodada; es el motivo de la restricción anterior.
- **Esfuerzo:** 2 días.

### Candidatos evaluados y descartados (resumen)

- **a. Store-and-forward de nodos amigos:** NO ENCONTRADO en bitchat; RBS ya lo tiene. No portar; solo inspirar el outbox del emisor (Idea 2).
- **d. Wire format `BitchatPacket`:** cabecera 14/16 B + `senderID` 8 B + firma 64 B (`BinaryProtocol.kt:59-90`) no cabe en BLE Legacy de 24 B útiles sin romper `HeartbeatFrame` y `MeshHeader`. No adoptar.
- **e. Noise XX:** 3 viajes interactivos por par, sesiones en memoria y AD nulo; RBS ya usa ChaCha20-Poly1305 + Ed25519 ligado a manifiestos del backend. Viola `docs/AGENTS.md`. No portar.
- **f. Nostr dual transport:** requiere relays públicos, favoritos mutuos e identidad extra; RBS ya tiene Fastify + PostgreSQL + FCM + outbox Room. No adoptar para la malla de carretera.
- **g. Otras:** source-routing con grafo confirmado y compression/padding son útiles conceptualmente, pero exigen cambiar el wire format; se dejan fuera del plan por ahora.

---

## TAREA 3 — Plan de adaptación por fases

> Nota: Fase 1 de la migración GATT está commiteada en `0c9e25a`, pero su verificación en TECNO/REDMI sigue pendiente. Ninguna fase debe presentarse como validada sin logcat/HUD reales.

### Fase 1 (1–2 días) — Resiliencia del escáner BLE  [idea 1 + quick win]

- **Objetivo:** que ni `BleAdvTransport` ni `GattHeartbeatClient` queden con el scanner muerto silenciosamente ni bloqueados por errores 1/2/3/5/6.
- **Archivos RBS:** `core/transport/BleAdvTransport.kt`, `core/transport/GattHeartbeatClient.kt`, `core/mesh/RideService.kt` (diagnóstico), tests `BleAdvTransportWatchdogTest.kt` (archivo ya existente sin commitear: no mezclar) y `GattHeartbeatClientTest.kt`.
- **Tests JVM:** rate-limit 5 s; `scanningDesired=false` cancela reintentos; secuencia de backoff por código; `onScanFailed` del fake del cliente GATT dispara reinicio.
- **Verificación hardware:** en TECNO y REDMI, repetir 5–10 min con logcat filtrando `ScanCallback.onScanFailed`, `ScanWatchdog`, `GattHeartbeat connected`, `notifyHeartbeat`, `onCharacteristicChanged`, y HUD `2 riders`.
- **Riesgo de regresión:** muy bajo; no toca protocolo, GATT de voz, crypto, PTT ni `PeerPresencePolicy`.

### Fase 2 (2–3 días) — Outbox saliente + relay probabilístico  [ideas 2 y 3]

- **Objetivo:** evitar pérdida silenciosa de unicast en `STALE_GRACE` y reducir colisiones en convoy mediano.
- **Archivos RBS:** `core/mesh/MeshRelayEngine.kt`, `core/mesh/text/FriendNodeBuffer.kt` (solo si se reutiliza su disciplina RAM/R12, sin cambiar su contrato), `core/mesh/RideService.kt`, tests `MeshRelayEngineTest.kt` / `DeduplicationTableTest.kt`.
- **Tests JVM:** SOS/SOS_ACK siempre 1.0 con 20 peers; probabilidad y jitter solo en tráfico normal; drenado tras 2 heartbeats sin superar 1 mensaje/1–2 s; limpieza en `stopAll`.
- **Verificación hardware:** separar equipos hasta `STALE_GRACE`, enviar mensaje táctico, acercar y comprobar entrega automática; SOS controlado para confirmar latencia y TTS único.
- **Riesgo de regresión:** bajo-medio (airtime y `sendMutex`); mitigado con espaciado y prioridad.

### Fase 3 (opcional, 2–3 días) — Gossip ligero + perfil de energía  [ideas 4 y 5]

- **Objetivo:** recuperar señales perdidas tras bache y extender batería en esperas, sin tocar rodada activa.
- **Archivos RBS:** `core/mesh/MeshRelayEngine.kt` (`TYPE_CONTROL_SYNC` TTL 0, cooldown 60 s), `core/power/` (nueva política pura), `core/transport/BleAdvTransport.kt`, `core/mesh/RideService.kt`.
- **Tests JVM:** cooldown, TTL 0 no reenviado, sin duplicados en UI; transiciones batería/carga/peers; perfil activo siempre `LOW_LATENCY`.
- **Verificación hardware:** apagar BT 2 min en un equipo, enviar 2 señales desde el otro, reactivar y verificar sincronización tras `PEER_BACK`; confirmar que con batería >20 % no cambia el perfil de scan.
- **Riesgo de regresión:** medio; duty cycle en MIUI puede empeorar RX si se activa por error. Exigir guardas estrictas.

---

## TAREA 4 — Recomendación final

1. **Implementar primero:** Idea 1 / quick win — `onScanFailed` + rate-limit de 5 s + `scanningDesired` en `BleAdvTransport.kt` y `GattHeartbeatClient.kt`. Es la de menor riesgo y ataca la causa de campo conocida; el cliente GATT recién introducido hereda el mismo punto ciego.
2. **NO implementar:** portar Noise XX ni su librería embebida; adoptar `BitchatPacket`; introducir Nostr como transporte de la malla; crear un friend node “copiando” bitchat (no existe allí y RBS ya tiene `FriendNodeBuffer`). Tampoco los canales de grupo PBKDF2+AES-GCM de bitchat.
3. **Fase posterior:** Idea 3 (relay probabilístico) y Idea 2 (outbox) después de validar Fase 1 en hardware; Idea 4 (gossip) e Idea 5 (energía) solo tras Prueba D cerrada bilateralmente.

## ENTREGABLE ADICIONAL — Quick win (< 1 día, bajo riesgo)

**Manejo completo de `onScanFailed` + rate-limit de 5 s en `BleAdvTransport.kt`** (y el mismo patrón en `GattHeartbeatClient.kt`).

- **Tiempo:** 3–4 h con tests JVM.
- **Cambio:** `lastScanStartEpochMs` con mínimo 5 s entre `startScan`; `scanningDesired` para distinguir pausa intencional de caída; en `onScanFailed`, limpiar registro con `stopScan(force)` y reprogramar: 3 s (códigos 1/2/3), 9 s (5), 10 s (6), sin reintento en 4 (feature unsupported); backoff acotado a 30 s.
- **Por qué aparte:** autocontenido, no toca GATT de voz, crypto, `HeartbeatFrame`, PTT ni UI. **No mezclar** con el watchdog de `BleAdvTransport.kt` ya modificado y sin commitear.

---

**Cierre:** este documento es solo análisis. No se han modificado archivos de código de RBS, no hay commit ni push, y no se presentan datos de hardware como verificados. Toda verificación futura debe acompañarse de logcat/HUD reales de TECNO y REDMI.
