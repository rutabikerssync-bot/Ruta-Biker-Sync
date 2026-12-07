package com.rutabikersync.app.core.transport

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.bluetooth.le.AdvertisingSet
import android.bluetooth.le.AdvertisingSetCallback
import android.bluetooth.le.AdvertisingSetParameters
import android.bluetooth.le.BluetoothLeAdvertiser
import android.bluetooth.le.BluetoothLeScanner
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.os.Build
import android.os.ParcelUuid
import android.util.Log
import androidx.annotation.RequiresApi
import com.rutabikersync.app.core.mesh.MeshHeader
import com.rutabikersync.app.core.mesh.SensitiveFrameEnvelope
import com.rutabikersync.app.core.protocol.MeshPacket
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger

/**
 * Implementación real de Transport sobre BLE Advertising ("emitir y escuchar").
 *
 * Cumple DESIGN.md §3 y MEMORY.md D2 / D27:
 * - Usa BLE Extended Advertising + Coded PHY si el teléfono lo soporta (mayor alcance en carretera).
 * - Cae automáticamente a BLE Legacy Advertising (paquete de 20 bytes en Service Data) si no lo soporta.
 */
class BleAdvTransport(
    context: Context,
    modeOverride: TransportModeOverride? = null,
    @Volatile var advertisingBurstDurationMs: Int = DEFAULT_ADVERTISING_BURST_DURATION_MS,
    @Volatile var txRxRole: TxRxRole = TxRxRole.BOTH,
    @Volatile var unfilteredScanDiagnostic: Boolean = false,
    @Volatile var advertisingDeliveryMode: AdvertisingDeliveryMode = AdvertisingDeliveryMode.BURST
) : Transport {

    @Volatile
    var modeOverride: TransportModeOverride? = modeOverride
        set(value) {
            field = value
            updateResolvedModeCache(cachedCapabilities)
        }

    enum class AdvertisingDeliveryMode(val code: String, val displayLabel: String) {
        BURST("BURST_1S", "RÁFAGA 1 s"),
        CONTINUOUS("CONTINUOUS", "CONTINUO");

        companion object {
            fun fromCode(code: String?): AdvertisingDeliveryMode =
                entries.firstOrNull { it.code.equals(code, ignoreCase = true) } ?: BURST
        }
    }

    enum class TxRxRole(val code: String, val displayLabel: String) {
        BOTH("BOTH", "Tx y Rx (Normal)"),
        TX_ONLY("TX_ONLY", "Solo Emitir (Tx)"),
        RX_ONLY("RX_ONLY", "Solo Escuchar (Rx)");

        companion object {
            fun fromCode(code: String?): TxRxRole =
                entries.firstOrNull { it.code.equals(code, ignoreCase = true) } ?: BOTH
        }
    }

    enum class TransportModeOverride(val code: String, val displayLabel: String) {
        LEGACY_1M("LEGACY_1M", "Legacy (1M)"),
        EXTENDED_1M("EXTENDED_1M", "Extendido (1M)"),
        EXTENDED_CODED_PHY("EXTENDED_CODED_PHY", "Extendido + Coded PHY");

        companion object {
            fun fromCode(code: String?): TransportModeOverride? =
                entries.firstOrNull { it.code.equals(code, ignoreCase = true) }
        }
    }

    companion object {
        const val DEFAULT_ADVERTISING_BURST_DURATION_MS: Int = 1_000
        val SUPPORTED_BURST_DURATIONS_MS: List<Int> = listOf(300, 600, 1_000, 1_500)

        val MESH_SERVICE_UUID: ParcelUuid = ParcelUuid(
            UUID.fromString("0000B1CE-0000-1000-8000-00805F9B34FB")
        )

        /**
         * P0.1: pista pura para el cableado GATT. Siempre devuelve la MAC del scan; el shortId
         * es null para `SensitiveFrameEnvelope` porque el cifrado NO autentica la identidad
         * del remitente. La identidad la resuelve `MeshRelayEngine` tras validar el sobre.
         */
        fun peerAddressHint(rawAddress: String?, bytes: ByteArray): Pair<String, UShort?>? {
            if (rawAddress.isNullOrBlank()) return null
            val shortId = if (SensitiveFrameEnvelope.isEnvelope(bytes)) {
                null
            } else if (bytes.size == MeshPacket.PACKET_SIZE_BYTES) {
                runCatching { MeshPacket.fromByteArray(bytes).shortId }.getOrNull()
            } else {
                runCatching { MeshHeader.fromByteArray(bytes, 0).senderShortId }.getOrNull()
            }
            return rawAddress to shortId
        }

        private const val TAG = "BleAdvTransport"

        /**
         * Ráfaga por fragmento tan larga como un heartbeat (1s): en campo, 300 ms solo
         * entregaba 2 de 3 fragmentos por pérdida en el scanner (RX_RAW parcial).
         * Cada fragmento se repite [FRAGMENT_REPEATS] veces: en campo, el último
         * fragmento (idx=3, 10 B) se perdía mientras idx=0..2 llegaban duplicados.
         */
        private const val FRAGMENT_BURST_MS = 1000
        private const val FRAGMENT_GAP_MS = 120L
        private const val FRAGMENT_REPEATS = 2

        /**
         * Heartbeats de posición: el sobre AEAD convierte los 20 B del paquete en 52 B,
         * que son 4 fragmentos. Con el perfil estándar eso son 4 × 2 × 1120 ms ≈ 9 s
         * serializados en `sendMutex`, y el bucle de heartbeats baja de 3 s a ~18 s
         * (evidencia: docs/evidence/cadence_root_cause_20261124). Perfil propio para
         * POSITION: se conserva la ráfaga de 1 s que entregaba los 4 fragmentos en campo
         * y se baja a 1 repetición: 4 × 1120 ms ≈ 4,5 s. El perfil 300/20/1 reducía el
         * airtime a 1,3 s pero el scanner solo reensamblaba 4 de 34 heartbeats, así que
         * se descartó (evidencia: docs/evidence/cadence_root_cause_20261124).
         * VOICE/PTT y los demás priority conservan el perfil estándar.
         */
        const val POSITION_FRAGMENT_BURST_MS = 1_000
        const val POSITION_FRAGMENT_GAP_MS = 120L
        const val POSITION_FRAGMENT_REPEATS = 1

        /**
         * Watchdog del ScanCallback (mitiga throttling vendor MIUI/HyperOS):
         * - [SCAN_WATCHDOG_SILENCE_MS]: tiempo máximo sin recibir ningún anuncio antes de
         *   reiniciar el scan. Debe ser mayor que T_nominal (~40.5 s) para no interferir
         *   con gaps legítimos. Se elige 60 s = 1.5 × T.
         * - [SCAN_WATCHDOG_CHECK_INTERVAL_MS]: con qué frecuencia comprueba el watchdog.
         *   30 s da dos revisiones por ventana de silencio.
         */
        const val SCAN_WATCHDOG_SILENCE_MS: Long = 60_000L
        const val SCAN_WATCHDOG_CHECK_INTERVAL_MS: Long = 30_000L

        /**
         * Voz PTT: MISMA lógica de espera (BURST_MS + GAP_MS) que el chat, pero con ráfaga
         * corta. Con los valores del chat un VoicePacket de 80-100 B son 6 fragmentos
         * × (1000 + 120) ms × 2 repeticiones ≈ 13 s por trama, incompatible con la
         * latencia objetivo de 1-3 s. No se toca el codec de fragmentación ni el de audio.
         */
        private const val VOICE_FRAGMENT_BURST_MS = 300
        private const val VOICE_FRAGMENT_GAP_MS = 20L
        private const val VOICE_FRAGMENT_REPEATS = 2

        fun describeScanSettings(effectiveMode: String): String {
            val isExtended = effectiveMode == "EXTENDED_1M" || effectiveMode == "EXTENDED_CODED_PHY"
            return if (isExtended) {
                "SCAN_MODE_LOW_LATENCY (2) | legacy=false (Legacy+Extended) | phy=PHY_LE_ALL_SUPPORTED (255: 1M+Coded) | reportDelay=0ms"
            } else {
                "SCAN_MODE_LOW_LATENCY (2) | legacy=true (Legacy only) | phy=PHY_LE_1M (1) | reportDelay=0ms"
            }
        }

        fun describeAdvertiseFailure(errorCode: Int): String = when (errorCode) {
            AdvertiseCallback.ADVERTISE_FAILED_DATA_TOO_LARGE -> "ADVERTISE_FAILED_DATA_TOO_LARGE (1)"
            AdvertiseCallback.ADVERTISE_FAILED_TOO_MANY_ADVERTISERS -> "ADVERTISE_FAILED_TOO_MANY_ADVERTISERS (2)"
            AdvertiseCallback.ADVERTISE_FAILED_ALREADY_STARTED -> "ADVERTISE_FAILED_ALREADY_STARTED (3)"
            AdvertiseCallback.ADVERTISE_FAILED_INTERNAL_ERROR -> "ADVERTISE_FAILED_INTERNAL_ERROR (4)"
            AdvertiseCallback.ADVERTISE_FAILED_FEATURE_UNSUPPORTED -> "ADVERTISE_FAILED_FEATURE_UNSUPPORTED (5)"
            else -> "ADVERTISE_FAILED_UNKNOWN ($errorCode)"
        }

        fun describeScanFailure(errorCode: Int): String = when (errorCode) {
            ScanCallback.SCAN_FAILED_ALREADY_STARTED -> "SCAN_FAILED_ALREADY_STARTED (1)"
            ScanCallback.SCAN_FAILED_APPLICATION_REGISTRATION_FAILED -> "SCAN_FAILED_APPLICATION_REGISTRATION_FAILED (2)"
            ScanCallback.SCAN_FAILED_INTERNAL_ERROR -> "SCAN_FAILED_INTERNAL_ERROR (3)"
            ScanCallback.SCAN_FAILED_FEATURE_UNSUPPORTED -> "SCAN_FAILED_FEATURE_UNSUPPORTED (4)"
            5 -> "SCAN_FAILED_OUT_OF_HARDWARE_RESOURCES (5)"
            6 -> "SCAN_FAILED_SCANNING_TOO_FREQUENTLY (6)"
            else -> "SCAN_FAILED_UNKNOWN ($errorCode)"
        }
    }

    data class BleCapabilities(
        val bluetoothSupported: Boolean,
        val bluetoothEnabled: Boolean,
        val multipleAdvertisementSupported: Boolean,
        val extendedAdvertisingSupported: Boolean,
        val le2MPhySupported: Boolean = false,
        val codedPhySupported: Boolean,
        val maxAdvertisingDataLength: Int = 0
    ) {
        val recommendedMode: String
            get() = when {
                !bluetoothSupported -> "UNSUPPORTED"
                multipleAdvertisementSupported -> "LEGACY_1M"
                else -> "SCAN_ONLY"
            }

        fun resolveEffectiveMode(override: TransportModeOverride? = null): String {
            if (!bluetoothSupported) return "UNSUPPORTED"
            return when (override) {
                TransportModeOverride.LEGACY_1M ->
                    if (multipleAdvertisementSupported) "LEGACY_1M" else "SCAN_ONLY"
                TransportModeOverride.EXTENDED_1M -> when {
                    extendedAdvertisingSupported -> "EXTENDED_1M"
                    multipleAdvertisementSupported -> "LEGACY_1M"
                    else -> "SCAN_ONLY"
                }
                TransportModeOverride.EXTENDED_CODED_PHY -> when {
                    extendedAdvertisingSupported && codedPhySupported -> "EXTENDED_CODED_PHY"
                    extendedAdvertisingSupported -> "EXTENDED_1M"
                    multipleAdvertisementSupported -> "LEGACY_1M"
                    else -> "SCAN_ONLY"
                }
                null -> recommendedMode
            }
        }
    }

    private val bluetoothManager = context.applicationContext.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
    private val bluetoothAdapter: BluetoothAdapter? = bluetoothManager?.adapter
    private var advertiser: BluetoothLeAdvertiser? = null
    private var scanner: BluetoothLeScanner? = null

    private val _incoming = MutableSharedFlow<ByteArray>(
        replay = 0,
        extraBufferCapacity = 128,
        onBufferOverflow = BufferOverflow.DROP_OLDEST
    )
    override val incoming: Flow<ByteArray> = _incoming.asSharedFlow()

    private val _incomingPackets = MutableSharedFlow<Transport.IncomingPacket>(
        replay = 0,
        extraBufferCapacity = 128,
        onBufferOverflow = BufferOverflow.DROP_OLDEST
    )
    override val incomingPackets: Flow<Transport.IncomingPacket> = _incomingPackets.asSharedFlow()

    @Volatile
    private var cachedCapabilities: BleCapabilities? = null

    @Volatile
    private var cachedEffectiveMode: String = "UNSUPPORTED"

    @Volatile
    private var cachedTransportName: String = "BleAdvTransport(UNSUPPORTED)"

    @Volatile
    private var scanWorkerScope: kotlinx.coroutines.CoroutineScope? = null

    private fun updateResolvedModeCache(caps: BleCapabilities?) {
        val resolved = (caps ?: cachedCapabilities ?: queryCapabilities(forceRefresh = true))
            .resolveEffectiveMode(modeOverride)
        cachedEffectiveMode = resolved
        cachedTransportName = "BleAdvTransport($resolved)"
    }

    val effectiveMode: String
        get() {
            if (cachedCapabilities == null) {
                refreshCapabilitiesCache()
            }
            return cachedEffectiveMode
        }

    override val name: String
        get() {
            if (cachedCapabilities == null) {
                refreshCapabilitiesCache()
            }
            return cachedTransportName
        }

    /** Refreshes the cached capabilities and mode string (safe to call from start() or diagnostics). */
    fun refreshCapabilitiesCache(): BleCapabilities {
        val fresh = queryCapabilities(forceRefresh = true)
        cachedCapabilities = fresh
        updateResolvedModeCache(fresh)
        return fresh
    }

    /** Builds hardware ScanFilter for company ID 0x5242 unless diagnostic unfiltered scan is active. */
    internal fun buildScanFilters(): List<ScanFilter> {
        val builder = ScanFilter.Builder()
        if (!unfilteredScanDiagnostic) {
            builder.setManufacturerData(0x5242, ByteArray(0), ByteArray(0))
        }
        return listOf(builder.build())
    }

    private var activeLegacyCallback: AdvertiseCallback? = null

    /** Serializa TODAS las emisiones: un heartbeat no debe cortar una ráfaga de fragmentos. */
    private val sendMutex = Mutex()
    /** Inicio aleatorio para minimizar colision de sessionId cuando sourceKey no esta disponible (MAC rotada/null). */
    private val fragmentSessionCounter = AtomicInteger(kotlin.random.Random.nextInt(0x10000))
    private val fragmentReassembler = BleFragmentationCodec.Reassembler()
    private var lastLoggedFragmentCrcFailures: Long = 0L
    private var activeAdvertisingSet: AdvertisingSet? = null
    private var activeAdvertisingSetCallback: AdvertisingSetCallback? = null
    private var activeAdvertisingSetMode: String? = null
    private var currentAdvertisingPriority: Transport.Priority? = null
    /** Coalescing de POSITION: si llega una posicion nueva mientras TX esta ocupado, se conserva solo la ultima. */
    private val pendingHeartbeatPayload = java.util.concurrent.atomic.AtomicReference<ByteArray?>(null)
    private val heartbeatDrainMutex = Mutex()
    /** SOS single-flight: evita encolar multiples SOS fragmentados detras de sendMutex. */
    private val sosTxInFlight = java.util.concurrent.atomic.AtomicBoolean(false)
    private val pendingSosPayload = java.util.concurrent.atomic.AtomicReference<ByteArray?>(null)

    // --- Watchdog del ScanCallback ---
    /**
     * Epoch ms del último paquete **reensamblado con éxito**. 0 = nunca ha recibido.
     *
     * No se actualiza con fragmentos sueltos: en la evidencia de campo (REDMI, 2026-11-24)
     * un único `idx=0` aislado reiniciaba la sequía de 60 s y el watchdog nunca disparaba,
     * aunque ninguna sesión llegara a completarse (1,9 fragmentos/sesión, 13/369 reensamblados).
     */
    @Volatile internal var lastScanRxEpochMs: Long = 0L
    /** Número de veces que el watchdog reinició el scan por sequía. */
    val scanWatchdogRestartCount = AtomicInteger(0)
    /** Job del watchdog; vive entre start() y stop(). */
    private var scanWatchdogJob: kotlinx.coroutines.Job? = null
    /** Scope inyectable para tests; en producción se crea en start(). */
    @Volatile internal var watchdogScope: kotlinx.coroutines.CoroutineScope? = null
    @Volatile private var ownsWatchdogScope: Boolean = false
    /** True mientras la sesión quiera escanear; evita reintentos después de stop(). */
    @Volatile private var scanningDesired: Boolean = false
    /** Fallos consecutivos que alimentan el backoff de reconexión del ScanCallback. */
    private var consecutiveScanFailures: Int = 0
    /** Reintento programado tras onScanFailed; se cancela al detener el transporte. */
    private var scanRetryJob: kotlinx.coroutines.Job? = null

    /**
     * Notificación de la dirección Bluetooth completa de un peer de malla. La usa
     * GattVoiceTransport para elegir rol y conectarse SIN iniciar un escaneo adicional,
     * de modo que el advertising de chat/SOS/heartbeats no se modifica.
     */
    var onPeerAddressDiscovered: ((address: String, senderShortId: UShort?) -> Unit)? = null
    private val activeExtendedCallbacks = java.util.concurrent.ConcurrentHashMap.newKeySet<AdvertisingSetCallback>()

    @Volatile
    var advertisingSetsStartedCount: Int = 0
        private set

    @Volatile
    var advertisingSetsStoppedCount: Int = 0
        private set

    @Volatile
    var advertisingBurstsStartedCount: Int = 0
        private set

    @Volatile
    var advertisingBurstsSuccessCount: Int = 0
        private set

    @Volatile
    var advertisingFailuresCount: Int = 0
        private set

    @Volatile
    var lastAdvertisingFailure: String? = null
        private set

    @Volatile
    var scanStartsCount: Int = 0
        private set

    @Volatile
    var scanFailuresCount: Int = 0
        private set

    @Volatile
    var lastScanFailure: String? = null
        private set

    @Volatile
    var lastMeasuredTxPowerDbm: Int? = null
        private set

    fun currentAdvertisingIntervalDescription(mode: String = effectiveMode): String =
        if (mode == "EXTENDED_1M" || mode == "EXTENDED_CODED_PHY") {
            "INTERVAL_MEDIUM (400 slots = 250ms) / SOS: INTERVAL_LOW (160 slots = 100ms)"
        } else {
            "ADVERTISE_MODE_BALANCED (~250ms) / SOS: ADVERTISE_MODE_LOW_LATENCY (~100ms)"
        }

    /** Contadores de descarte del reensamblado, expuestos al informe de campo sin tocar el wire. */
    fun fragmentReassemblyStats(): BleFragmentationCodec.ReassemblyStats = fragmentReassembler.stats

    fun currentTxPowerDescription(mode: String = effectiveMode): String =
        if (mode == "EXTENDED_1M" || mode == "EXTENDED_CODED_PHY") {
            "TX_POWER_HIGH (+1 dBm nominal)"
        } else {
            "ADVERTISE_TX_POWER_HIGH (+1 dBm nominal)"
        }

    fun queryCapabilities(forceRefresh: Boolean = false): BleCapabilities {
        if (!forceRefresh) {
            cachedCapabilities?.let { return it }
        }
        val adapter = bluetoothAdapter ?: return BleCapabilities(
            bluetoothSupported = false,
            bluetoothEnabled = false,
            multipleAdvertisementSupported = false,
            extendedAdvertisingSupported = false,
            le2MPhySupported = false,
            codedPhySupported = false,
            maxAdvertisingDataLength = 0
        ).also {
            cachedCapabilities = it
            updateResolvedModeCache(it)
        }
        return BleCapabilities(
            bluetoothSupported = true,
            bluetoothEnabled = adapter.isEnabled,
            multipleAdvertisementSupported = adapter.isMultipleAdvertisementSupported,
            extendedAdvertisingSupported = adapter.isLeExtendedAdvertisingSupported,
            le2MPhySupported = runCatching { adapter.isLe2MPhySupported }.getOrDefault(false),
            codedPhySupported = adapter.isLeCodedPhySupported,
            maxAdvertisingDataLength = runCatching { adapter.leMaximumAdvertisingDataLength }.getOrDefault(0)
        ).also {
            cachedCapabilities = it
            updateResolvedModeCache(it)
        }
    }

    @SuppressLint("MissingPermission")
    override suspend fun start() {
        val adapter = bluetoothAdapter ?: return
        val caps = refreshCapabilitiesCache()
        if (!caps.bluetoothEnabled) return
        advertiser = adapter.bluetoothLeAdvertiser
        scanner = adapter.bluetoothLeScanner
        if (scanWorkerScope == null) {
            scanWorkerScope = kotlinx.coroutines.CoroutineScope(
                kotlinx.coroutines.Dispatchers.Default + kotlinx.coroutines.SupervisorJob()
            )
        }

        scanningDesired = txRxRole != TxRxRole.TX_ONLY
        if (scanningDesired) {
            val filters = buildScanFilters()
            val mode = cachedEffectiveMode
            lastScanRxEpochMs = System.currentTimeMillis() // base: se considera "justo arrancado"
            scanStartsCount++
            Log.i(TAG, "startScan (invocation #$scanStartsCount) mode=$mode diagnostic=$unfilteredScanDiagnostic")
            runCatching {
                scanner?.startScan(filters, buildScanSettings(), scanCallback)
            }.onFailure { ex ->
                scanFailuresCount++
                val desc = "START_SCAN_THREW: ${ex.message}"
                lastScanFailure = desc
                Log.e(TAG, "scanner.startScan threw exception", ex)
            }

            // Lanzar watchdog en el scope inyectado (tests) o crear uno ad-hoc con IO dispatcher
            val scope = watchdogScope
                ?: kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.IO + kotlinx.coroutines.SupervisorJob())
                    .also {
                        watchdogScope = it
                        ownsWatchdogScope = true
                    }
            scanWatchdogJob?.cancel()
            scanWatchdogJob = scope.launch {
                startScanWatchdog()
            }
        } else {
            Log.i(TAG, "startScan omitido: rol TX_ONLY activo")
        }
    }

    /**
     * Watchdog de sequía del ScanCallback.
     *
     * Se ejecuta cada [SCAN_WATCHDOG_CHECK_INTERVAL_MS] y, si detecta que no se ha
     * reensamblado ningún paquete en los últimos [SCAN_WATCHDOG_SILENCE_MS], reinicia el scan
     * con `stopScan`+`startScan`. Mitiga el throttling del stack BT vendor (MIUI/HyperOS)
     * que silencia el ScanCallback sin reportar `SCAN_FAILED_SCANNING_TOO_FREQUENTLY`.
     *
     * Se loguea con nivel `W` para que sea capturable en campo con el filtro habitual
     * (`BleAdvTransport:W` o superior).
     */
    @SuppressLint("MissingPermission")
    internal suspend fun startScanWatchdog() {
        while (kotlinx.coroutines.currentCoroutineContext().isActive) {
            kotlinx.coroutines.delay(SCAN_WATCHDOG_CHECK_INTERVAL_MS)
            if (txRxRole == TxRxRole.TX_ONLY) continue
            val sc = scanner ?: continue
            val silenceMs = System.currentTimeMillis() - lastScanRxEpochMs
            if (silenceMs >= SCAN_WATCHDOG_SILENCE_MS) {
                val restartNum = scanWatchdogRestartCount.incrementAndGet()
                Log.w(
                    TAG,
                    "ScanWatchdog: silencio de ${silenceMs}ms >= ${SCAN_WATCHDOG_SILENCE_MS}ms — " +
                        "reiniciando ScanCallback (restart #$restartNum)"
                )
                runCatching { sc.stopScan(scanCallback) }
                    .onFailure { Log.w(TAG, "ScanWatchdog stopScan falló: ${it.message}") }
                lastScanRxEpochMs = System.currentTimeMillis()
                runCatching {
                    scanStartsCount++
                    sc.startScan(buildScanFilters(), buildScanSettings(), scanCallback)
                }.onFailure { ex ->
                    scanFailuresCount++
                    val desc = "WATCHDOG_RESTART_SCAN_THREW: ${ex.message}"
                    lastScanFailure = desc
                    Log.e(TAG, "ScanWatchdog: startScan falló", ex)
                }
            }
        }
    }

    /** Construye los [ScanSettings] con los mismos parámetros que [start], reutilizable por el watchdog. */
    @SuppressLint("MissingPermission")
    internal fun buildScanSettings(): ScanSettings {
        val adapter = bluetoothAdapter
        val builder = ScanSettings.Builder()
            .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
            .setReportDelay(0L)
            .setCallbackType(ScanSettings.CALLBACK_TYPE_ALL_MATCHES)
            .setMatchMode(ScanSettings.MATCH_MODE_AGGRESSIVE)
            .setNumOfMatches(ScanSettings.MATCH_NUM_MAX_ADVERTISEMENT)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && adapter != null) {
            if (adapter.isLeExtendedAdvertisingSupported) {
                builder.setLegacy(false).setPhy(ScanSettings.PHY_LE_ALL_SUPPORTED)
            } else {
                builder.setLegacy(true).setPhy(BluetoothDevice.PHY_LE_1M)
            }
        }
        return builder.build()
    }

    @SuppressLint("MissingPermission")
    override suspend fun stop() {
        scanningDesired = false
        scanRetryJob?.cancel()
        scanRetryJob = null
        scanWatchdogJob?.cancel()
        scanWatchdogJob = null
        if (ownsWatchdogScope) {
            watchdogScope?.cancel()
            watchdogScope = null
            ownsWatchdogScope = false
        }
        scanWorkerScope?.cancel()
        scanWorkerScope = null
        runCatching {
            scanner?.stopScan(scanCallback)
            activeLegacyCallback?.let { advertiser?.stopAdvertising(it) }
            stopAllActiveExtendedAdvertisingSets()
        }
        activeAdvertisingSet = null
        activeLegacyCallback = null
        activeAdvertisingSetCallback = null
        activeAdvertisingSetMode = null
        currentAdvertisingPriority = null
    }

    @SuppressLint("MissingPermission")
    private fun stopAllActiveExtendedAdvertisingSets() {
        val adv = advertiser
        val cb = activeAdvertisingSetCallback
        if (adv != null && cb != null) {
            if (activeExtendedCallbacks.remove(cb)) {
                runCatching { adv.stopAdvertisingSet(cb) }
                advertisingSetsStoppedCount++
            }
        }
        activeAdvertisingSet = null
        activeAdvertisingSetCallback = null
        val snapshot = activeExtendedCallbacks.toList()
        for (extraCb in snapshot) {
            if (activeExtendedCallbacks.remove(extraCb)) {
                runCatching { adv?.stopAdvertisingSet(extraCb) }
                advertisingSetsStoppedCount++
            }
        }
    }

    @RequiresApi(Build.VERSION_CODES.O)
    private fun buildAdvertisingSetParameters(
        mode: String,
        caps: BleCapabilities,
        priority: Transport.Priority,
        isExtendedPhy: Boolean
    ): AdvertisingSetParameters {
        val interval = when (priority) {
            Transport.Priority.SOS, Transport.Priority.PEER_EVENT -> AdvertisingSetParameters.INTERVAL_LOW
            else -> AdvertisingSetParameters.INTERVAL_MEDIUM
        }
        val builder = AdvertisingSetParameters.Builder()
            .setConnectable(false)
            .setScannable(false)
            .setInterval(interval)
            .setTxPowerLevel(AdvertisingSetParameters.TX_POWER_HIGH)

        if (isExtendedPhy) {
            val useCodedPhy = mode == "EXTENDED_CODED_PHY" && caps.codedPhySupported
            val phy = if (useCodedPhy) BluetoothDevice.PHY_LE_CODED else BluetoothDevice.PHY_LE_1M
            builder.setLegacyMode(false)
                .setPrimaryPhy(phy)
                .setSecondaryPhy(phy)
        } else {
            builder.setLegacyMode(true)
                .setPrimaryPhy(BluetoothDevice.PHY_LE_1M)
        }
        return builder.build()
    }

    @SuppressLint("MissingPermission")
    private fun startLegacyContinuousFallback(
        adv: BluetoothLeAdvertiser,
        advertiseData: AdvertiseData,
        priority: Transport.Priority
    ) {
        activeLegacyCallback?.let { runCatching { adv.stopAdvertising(it) } }
        val advMode = when (priority) {
            Transport.Priority.SOS, Transport.Priority.PEER_EVENT -> AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY
            else -> AdvertiseSettings.ADVERTISE_MODE_BALANCED
        }
        val settings = AdvertiseSettings.Builder()
            .setAdvertiseMode(advMode)
            .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_HIGH)
            .setConnectable(false)
            .setTimeout(0) // 0 = Continuo indefinido (sin ráfagas con timeout)
            .build()

        val callback = object : AdvertiseCallback() {
            override fun onStartSuccess(settingsInEffect: AdvertiseSettings?) {
                advertisingBurstsSuccessCount++
                Log.i(TAG, "Legacy continuous advertise started successfully burst#=$advertisingBurstsStartedCount")
            }

            override fun onStartFailure(errorCode: Int) {
                advertisingFailuresCount++
                val desc = describeAdvertiseFailure(errorCode)
                lastAdvertisingFailure = desc
                Log.e(
                    TAG,
                    "Legacy continuous onStartFailure errorCode=$errorCode ($desc) totalFailures=$advertisingFailuresCount"
                )
            }
        }
        activeLegacyCallback = callback
        runCatching {
            advertisingSetsStartedCount++
            adv.startAdvertising(settings, advertiseData, callback)
        }.onFailure { ex ->
            advertisingFailuresCount++
            val desc = "START_LEGACY_ADV_THREW: ${ex.message}"
            lastAdvertisingFailure = desc
            Log.e(TAG, "startAdvertising threw exception", ex)
        }
    }

    @SuppressLint("MissingPermission")
    private fun startLegacyBurstFallback(
        adv: BluetoothLeAdvertiser,
        advertiseData: AdvertiseData,
        priority: Transport.Priority,
        burstMs: Int
    ) {
        activeLegacyCallback?.let { runCatching { adv.stopAdvertising(it) } }
        val advMode = when (priority) {
            Transport.Priority.SOS, Transport.Priority.PEER_EVENT -> AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY
            else -> AdvertiseSettings.ADVERTISE_MODE_BALANCED
        }
        val settings = AdvertiseSettings.Builder()
            .setAdvertiseMode(advMode)
            .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_HIGH)
            .setConnectable(false)
            .setTimeout(burstMs)
            .build()

        val callback = object : AdvertiseCallback() {
            override fun onStartSuccess(settingsInEffect: AdvertiseSettings?) {
                advertisingBurstsSuccessCount++
                Log.i(TAG, "Legacy burst advertise started successfully burst#=$advertisingBurstsStartedCount")
            }

            override fun onStartFailure(errorCode: Int) {
                advertisingFailuresCount++
                val desc = describeAdvertiseFailure(errorCode)
                lastAdvertisingFailure = desc
                Log.e(
                    TAG,
                    "Legacy burst onStartFailure errorCode=$errorCode ($desc) totalFailures=$advertisingFailuresCount burst#=$advertisingBurstsStartedCount"
                )
            }
        }
        activeLegacyCallback = callback
        runCatching {
            advertisingSetsStartedCount++
            adv.startAdvertising(settings, advertiseData, callback)
        }.onFailure { ex ->
            advertisingFailuresCount++
            val desc = "START_LEGACY_BURST_ADV_THREW: ${ex.message}"
            lastAdvertisingFailure = desc
            Log.e(TAG, "startAdvertising threw exception", ex)
        }
    }

    override suspend fun send(payload: ByteArray, priority: Transport.Priority) {
        // Heartbeats retransmitidos por relay usan la misma ruta corta/coalesced que el local.
        if (priority == Transport.Priority.POSITION) {
            sendHeartbeat(payload, priority)
            return
        }
        // SOS tiene prioridad: descarta posicion coalesced pendiente para no retrasar/ensuciar la emergencia.
        if (priority == Transport.Priority.SOS) {
            pendingHeartbeatPayload.set(null)
            sendSosSingleFlight(payload, priority)
            return
        }
        sendMutex.withLock {
            if (payload.size <= BleFragmentationCodec.MAX_MANUFACTURER_PAYLOAD_BYTES) {
                sendFrame(payload, priority, advertisingBurstDurationMs)
            } else {
                sendFragmented(payload, priority)
            }
        }
    }

    /**
     * SOS bounded/single-flight: max 1 envio SOS en vuelo + 1 pendiente (latest-wins).
     * Evita que el broadcaster (cada 2s x 60s) encole decenas de SOS fragmentados detras de sendMutex.
     */
    private suspend fun sendSosSingleFlight(payload: ByteArray, priority: Transport.Priority) {
        pendingSosPayload.set(payload.copyOf())
        if (!sosTxInFlight.compareAndSet(false, true)) {
            // Ya hay un SOS en vuelo: se conserva solo el mas reciente como pendiente.
            return
        }
        try {
            drainPendingSos(priority)
        } finally {
            sosTxInFlight.set(false)
            // Cierra ventana de carrera: si llego pendiente tras el ultimo drain pero antes de liberar.
            if (pendingSosPayload.get() != null && sosTxInFlight.compareAndSet(false, true)) {
                try {
                    drainPendingSos(priority)
                } finally {
                    sosTxInFlight.set(false)
                }
            }
        }
    }

    private suspend fun drainPendingSos(priority: Transport.Priority) {
        while (true) {
            val current = pendingSosPayload.getAndSet(null) ?: break
            sendMutex.withLock {
                if (current.size <= BleFragmentationCodec.MAX_MANUFACTURER_PAYLOAD_BYTES) {
                    sendFrame(current, priority, advertisingBurstDurationMs)
                } else {
                    // SOS fragmentado: 1 repeticion (perfil corto) para no bloquear TX.
                    sendFragmented(
                        payload = current,
                        priority = priority,
                        burstMs = POSITION_FRAGMENT_BURST_MS,
                        gapMs = POSITION_FRAGMENT_GAP_MS,
                        repeats = 1
                    )
                }
            }
        }
    }


    /** Heartbeats de posicion: perfil de rafaga corto solo cuando hay fragmentacion.
     *  Coalescing: si TX esta ocupado, guarda solo la ultima posicion (latest-wins) y la drena al salir. */
    override suspend fun sendHeartbeat(payload: ByteArray, priority: Transport.Priority) {
        if (!heartbeatDrainMutex.tryLock()) {
            pendingHeartbeatPayload.set(payload.copyOf())
            return
        }
        try {
            var next: ByteArray? = payload.copyOf()
            while (next != null) {
                val current = next
                next = null
                sendMutex.withLock {
                    if (current.size <= BleFragmentationCodec.MAX_MANUFACTURER_PAYLOAD_BYTES) {
                        sendFrame(current, priority, advertisingBurstDurationMs)
                    } else {
                        sendFragmented(
                            payload = current,
                            priority = priority,
                            burstMs = POSITION_FRAGMENT_BURST_MS,
                            gapMs = POSITION_FRAGMENT_GAP_MS,
                            repeats = POSITION_FRAGMENT_REPEATS
                        )
                    }
                }
                // Drena la ultima posicion pendiente (si llego otra mientras transmitiamos).
                next = pendingHeartbeatPayload.getAndSet(null)
            }
        } finally {
            heartbeatDrainMutex.unlock()
        }
    }



/**
     * Envío específico de voz PTT: usa el MISMO BleFragmentationCodec de 24 B que el chat,
     * con prioridad VOICE y la ráfaga corta descrita en [VOICE_FRAGMENT_BURST_MS].
     * No modifica Opus, ChaCha20-Poly1305 ni las constantes del chat.
     */
    suspend fun sendVoice(payload: ByteArray) {
        sendMutex.withLock {
            if (payload.size <= BleFragmentationCodec.MAX_MANUFACTURER_PAYLOAD_BYTES) {
                sendFrame(payload, Transport.Priority.VOICE, VOICE_FRAGMENT_BURST_MS)
            } else {
                sendFragmented(
                    payload = payload,
                    priority = Transport.Priority.VOICE,
                    burstMs = VOICE_FRAGMENT_BURST_MS,
                    gapMs = VOICE_FRAGMENT_GAP_MS,
                    repeats = VOICE_FRAGMENT_REPEATS
                )
            }
        }
    }

    /** Emite un payload cifrado en fragmentos de <=24 B, uno por ráfaga corta. */
    @SuppressLint("MissingPermission")
    private suspend fun sendFragmented(
        payload: ByteArray,
        priority: Transport.Priority,
        burstMs: Int = FRAGMENT_BURST_MS,
        gapMs: Long = FRAGMENT_GAP_MS,
        repeats: Int = FRAGMENT_REPEATS
    ) {
        val sessionId = fragmentSessionCounter.incrementAndGet() and 0xFFFF
        val frames = BleFragmentationCodec.fragment(payload, sessionId)
        Log.i(
            TAG,
            "FragmentTx session=$sessionId bytes=${payload.size} fragments=${frames.size} " +
                "maxBytes=${BleFragmentationCodec.MAX_MANUFACTURER_PAYLOAD_BYTES} priority=$priority"
        )
        repeat(repeats) {
            frames.forEach { frame ->
                sendFrame(frame, priority, burstMs)
                // sendFrame inicia la ráfaga en hardware y RETORNA enseguida: hay que esperar
                // a que termine antes de emitir el siguiente fragmento, o se solapan y el
                // scanner solo captura 2 de 4 (evidencia: FRAG_TX idx 0..3 en 400 ms).
                delay(burstMs.toLong() + gapMs)
            }
        }
    }

    @SuppressLint("MissingPermission")
    private suspend fun sendFrame(payload: ByteArray, priority: Transport.Priority, burstMs: Int) {
        if (txRxRole == TxRxRole.RX_ONLY) {
            Log.d(TAG, "send omitido: rol RX_ONLY activo")
            return
        }
        val adv = advertiser ?: return
        val caps = queryCapabilities()
        if (!caps.bluetoothEnabled || !caps.multipleAdvertisementSupported) return

        val advertiseData = AdvertiseData.Builder()
            .setIncludeDeviceName(false)
            .setIncludeTxPowerLevel(false)
            .addManufacturerData(0x5242, payload)
            .build()

        val mode = caps.resolveEffectiveMode(modeOverride)
        val isExtendedPhy = mode == "EXTENDED_1M" || mode == "EXTENDED_CODED_PHY"
        val supportsAdvertisingSet = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && caps.extendedAdvertisingSupported && isExtendedPhy

        advertisingBurstsStartedCount++
        Log.i(TAG, "BleAdvTransport.send burst#=$advertisingBurstsStartedCount mode=$mode delivery=$advertisingDeliveryMode priority=$priority")

        if (advertisingDeliveryMode == AdvertisingDeliveryMode.CONTINUOUS) {
            // MODO CONTINUO (Opción A): Mantener AdvertisingSet encendido indefinidamente y actualizar datos in-place
            if (supportsAdvertisingSet) {
                val currentSet = activeAdvertisingSet
                if (currentSet != null && activeAdvertisingSetMode == mode) {
                    val updateResult = runCatching {
                        currentSet.setAdvertisingData(advertiseData)
                        if (currentAdvertisingPriority != priority) {
                            currentAdvertisingPriority = priority
                            val newParams = buildAdvertisingSetParameters(mode, caps, priority, isExtendedPhy)
                            currentSet.setAdvertisingParameters(newParams)
                        }
                    }
                    if (updateResult.isSuccess) {
                        advertisingBurstsSuccessCount++
                        Log.d(TAG, "Continuous AdvertisingSet data updated in-place burst#=$advertisingBurstsStartedCount")
                        return
                    } else {
                        Log.w(TAG, "setAdvertisingData failed (${updateResult.exceptionOrNull()?.message}), restarting set")
                        stopAllActiveExtendedAdvertisingSets()
                    }
                }

                // Iniciar conjunto continuo si aún no está activo
                stopAllActiveExtendedAdvertisingSets()
                activeLegacyCallback?.let { runCatching { adv.stopAdvertising(it) } }
                activeLegacyCallback = null

                val params = buildAdvertisingSetParameters(mode, caps, priority, isExtendedPhy)
                currentAdvertisingPriority = priority
                activeAdvertisingSetMode = mode

                val callback = object : AdvertisingSetCallback() {
                    override fun onAdvertisingSetStarted(
                        advertisingSet: AdvertisingSet?,
                        txPower: Int,
                        status: Int
                    ) {
                        if (status == ADVERTISE_SUCCESS && advertisingSet != null) {
                            activeAdvertisingSet = advertisingSet
                            lastMeasuredTxPowerDbm = txPower
                            advertisingBurstsSuccessCount++
                            Log.i(TAG, "Continuous AdvertisingSet started successfully txPower=$txPower mode=$mode")
                        } else {
                            advertisingFailuresCount++
                            val desc = "ADV_SET_FAILED_STATUS_$status"
                            lastAdvertisingFailure = desc
                            Log.e(
                                TAG,
                                "onAdvertisingSetStarted failed status=$status ($desc) totalFailures=$advertisingFailuresCount"
                            )
                            activeAdvertisingSet = null
                            activeExtendedCallbacks.remove(this)
                        }
                    }

                    override fun onAdvertisingDataSet(advertisingSet: AdvertisingSet?, status: Int) {
                        if (status == ADVERTISE_SUCCESS) {
                            Log.d(TAG, "onAdvertisingDataSet confirmed burst#=$advertisingBurstsStartedCount")
                        } else {
                            Log.w(TAG, "onAdvertisingDataSet failed status=$status")
                        }
                    }

                    override fun onAdvertisingSetStopped(advertisingSet: AdvertisingSet?) {
                        Log.i(TAG, "Continuous AdvertisingSet stopped")
                        if (activeAdvertisingSet == advertisingSet) {
                            activeAdvertisingSet = null
                        }
                        activeExtendedCallbacks.remove(this)
                    }
                }
                activeExtendedCallbacks.add(callback)
                activeAdvertisingSetCallback = callback

                runCatching {
                    advertisingSetsStartedCount++
                    // duration = 0: emisión continua indefinida (sin ráfagas con timeout que apaguen la radio)
                    adv.startAdvertisingSet(params, advertiseData, null, null, null, 0, 0, callback)
                }.onFailure { ex ->
                    advertisingFailuresCount++
                    val desc = "START_ADV_SET_THREW: ${ex.message}"
                    lastAdvertisingFailure = desc
                    Log.e(TAG, "startAdvertisingSet threw exception, falling back to legacy", ex)
                    activeExtendedCallbacks.remove(callback)
                    activeAdvertisingSet = null

                    startLegacyContinuousFallback(adv, advertiseData, priority)
                }
            } else {
                stopAllActiveExtendedAdvertisingSets()
                startLegacyContinuousFallback(adv, advertiseData, priority)
            }
        } else {
            // MODO RÁFAGA: Ráfaga acotada en el tiempo (burstMs) para ahorro de energía
            if (supportsAdvertisingSet) {
                stopAllActiveExtendedAdvertisingSets()
                activeLegacyCallback?.let { runCatching { adv.stopAdvertising(it) } }
                activeLegacyCallback = null

                val params = buildAdvertisingSetParameters(mode, caps, priority, isExtendedPhy)
                currentAdvertisingPriority = priority
                activeAdvertisingSetMode = mode

                val callback = object : AdvertisingSetCallback() {
                    override fun onAdvertisingSetStarted(
                        advertisingSet: AdvertisingSet?,
                        txPower: Int,
                        status: Int
                    ) {
                        if (status == ADVERTISE_SUCCESS) {
                            lastMeasuredTxPowerDbm = txPower
                            advertisingBurstsSuccessCount++
                            Log.i(TAG, "Burst AdvertisingSet started successfully txPower=$txPower burst#=$advertisingBurstsStartedCount")
                        } else {
                            advertisingFailuresCount++
                            val desc = "BURST_ADV_SET_FAILED_STATUS_$status"
                            lastAdvertisingFailure = desc
                            Log.e(
                                TAG,
                                "Burst onAdvertisingSetStarted failed status=$status ($desc) totalFailures=$advertisingFailuresCount burst#=$advertisingBurstsStartedCount"
                            )
                            if (activeExtendedCallbacks.remove(this)) {
                                runCatching { adv.stopAdvertisingSet(this) }
                                advertisingSetsStoppedCount++
                            }
                        }
                    }

                    override fun onAdvertisingEnabled(
                        advertisingSet: AdvertisingSet?,
                        enable: Boolean,
                        status: Int
                    ) {
                        // Al expirar la ráfaga (durationUnits10Ms), el chip deshabilita el anuncio (enable = false).
                        // Liberamos el slot en hardware invocando stopAdvertisingSet(callback).
                        if (!enable && activeExtendedCallbacks.remove(this)) {
                            runCatching { adv.stopAdvertisingSet(this) }
                            advertisingSetsStoppedCount++
                            Log.d(TAG, "Burst AdvertisingSet slot freed after expiration")
                        }
                    }

                    override fun onAdvertisingSetStopped(advertisingSet: AdvertisingSet?) {
                        activeExtendedCallbacks.remove(this)
                    }
                }
                activeExtendedCallbacks.add(callback)
                activeAdvertisingSetCallback = callback

                val durationUnits10Ms = (burstMs / 10).coerceIn(10, 65_535)
                runCatching {
                    advertisingSetsStartedCount++
                    adv.startAdvertisingSet(params, advertiseData, null, null, null, durationUnits10Ms, 0, callback)
                }.onFailure { ex ->
                    advertisingFailuresCount++
                    val desc = "START_BURST_ADV_SET_THREW: ${ex.message}"
                    lastAdvertisingFailure = desc
                    Log.e(TAG, "Burst startAdvertisingSet threw exception, falling back to legacy", ex)
                    if (activeExtendedCallbacks.remove(callback)) {
                        advertisingSetsStoppedCount++
                    }
                    startLegacyBurstFallback(adv, advertiseData, priority, burstMs)
                }
            } else {
                stopAllActiveExtendedAdvertisingSets()
                startLegacyBurstFallback(adv, advertiseData, priority, burstMs)
            }
        }
    }

    private var lastFragmentRxDiagMs = 0L

    private fun logFragmentRxDiag(raw: ByteArray, rssi: Int) {
        val now = System.currentTimeMillis()
        if (now - lastFragmentRxDiagMs < 250L) return
        lastFragmentRxDiagMs = now
        val isFragment = raw.size >= BleFragmentationCodec.HEADER_BYTES &&
            raw[0] == BleFragmentationCodec.MAGIC_0 && raw[1] == BleFragmentationCodec.MAGIC_1
        if (!isFragment) {
            Log.i(TAG, "AdvRx bytes=${raw.size} head=${raw.take(2).joinToString(",")} rssi=$rssi")
            return
        }
        val idx = raw[4].toInt() and 0xFF
        val total = raw[5].toInt() and 0xFF
        Log.i(
            TAG,
            "FragmentRxRaw session=${((raw[2].toInt() and 0xFF) shl 8) or (raw[3].toInt() and 0xFF)} " +
                "idx=$idx total=$total bytes=${raw.size} rssi=$rssi"
        )
    }

    /** Log de observabilidad cada 10 descarte por CRC; no altera el reensamblado. */
    private fun logFragmentReassemblyDiag() {
        val failures = fragmentReassembler.stats.crcFailures.get()
        if (failures >= 10 && failures - lastLoggedFragmentCrcFailures >= 10) {
            lastLoggedFragmentCrcFailures = failures
            Log.w(
                TAG,
                "FragmentReassemble CRC_FAILURES=$failures " +
                    "sessionMismatch=${fragmentReassembler.stats.sessionMismatches.get()} " +
                    "expired=${fragmentReassembler.stats.expiredSessions.get()}"
            )
        }
    }

    private fun processScannedManufacturerPayload(
        raw: ByteArray,
        rssi: Int,
        rawAddr: String?,
        timestampNanos: Long?,
        logDiag: Boolean
    ) {
        if (logDiag) {
            logFragmentRxDiag(raw, rssi)
        }
        val bytes = fragmentReassembler.feed(raw, sourceKey = rawAddr)
        logFragmentReassemblyDiag()
        if (bytes == null) return
        // Solo un payload completo mata la sequía. Un fragmento suelto NO debe
        // reiniciar el watchdog: es exactamente el patrón que dejó a REDMI sin RX.
        lastScanRxEpochMs = System.currentTimeMillis()
        consecutiveScanFailures = 0
        if (logDiag && bytes !== raw) {
            Log.i(TAG, "FragmentReassembled bytes=${bytes.size} rssi=$rssi")
        }
        // P0.1: MAC siempre; identidad solo si el engine ya la autenticó.
        peerAddressHint(rawAddr, bytes)?.let { (address, shortId) ->
            runCatching { onPeerAddressDiscovered?.invoke(address, shortId) }
                .onFailure { Log.w(TAG, "onPeerAddressDiscovered falló: ${it.message}") }
        }
        val addrSuffix = rawAddr?.let {
            if (it.length >= 5 && it.contains(':')) it.takeLast(5) else it.takeLast(4)
        }
        val pkt = Transport.IncomingPacket(
            bytes = bytes,
            rssi = rssi,
            timestampEpochMs = System.currentTimeMillis(),
            senderAddressSuffix = addrSuffix,
            scanTimestampNanos = timestampNanos
        )
        _incomingPackets.tryEmit(pkt)
        _incoming.tryEmit(bytes)
    }

    private val scanCallback: ScanCallback = object : ScanCallback() {
        override fun onScanResult(callbackType: Int, result: ScanResult?) {
            val sr = result?.scanRecord
            val raw = sr?.getManufacturerSpecificData(0x5242)?.copyOf() ?: return
            val rssi = result.rssi
            val rawAddr = runCatching { result.device?.address }.getOrNull()
            val timestampNanos = result.timestampNanos.takeIf { it > 0L }
            val worker = scanWorkerScope
            if (worker != null) {
                worker.launch {
                    processScannedManufacturerPayload(raw, rssi, rawAddr, timestampNanos, logDiag = true)
                }
            } else {
                processScannedManufacturerPayload(raw, rssi, rawAddr, timestampNanos, logDiag = true)
            }
        }

        override fun onBatchScanResults(results: MutableList<ScanResult>?) {
            val batch = results?.mapNotNull { res ->
                val raw = res.scanRecord?.getManufacturerSpecificData(0x5242)?.copyOf() ?: return@mapNotNull null
                val rssi = res.rssi
                val rawAddr = runCatching { res.device?.address }.getOrNull()
                val timestampNanos = res.timestampNanos.takeIf { it > 0L }
                Triple(raw, rssi, rawAddr to timestampNanos)
            } ?: return
            if (batch.isEmpty()) return
            val worker = scanWorkerScope
            val runBatch: () -> Unit = {
                for ((raw, rssi, meta) in batch) {
                    processScannedManufacturerPayload(raw, rssi, meta.first, meta.second, logDiag = false)
                }
            }
            if (worker != null) {
                worker.launch { runBatch() }
            } else {
                runBatch()
            }
        }

        override fun onScanFailed(errorCode: Int) {
            scanFailuresCount++
            val desc = describeScanFailure(errorCode)
            lastScanFailure = desc
            val retry = BleScanBackoffPolicy.shouldRetry(errorCode)
            consecutiveScanFailures = BleScanBackoffPolicy.nextFailureCount(
                errorCode,
                consecutiveScanFailures
            )
            val delayMs = BleScanBackoffPolicy.delayMs(consecutiveScanFailures)
            Log.e(
                TAG,
                "ScanCallback.onScanFailed errorCode=$errorCode ($desc) " +
                    "totalScanFailures=$scanFailuresCount retry=$retry delayMs=$delayMs " +
                    "consecutive=$consecutiveScanFailures"
            )
            if (!retry || !scanningDesired) return

            scanRetryJob?.cancel()
            val scope = watchdogScope
                ?: kotlinx.coroutines.CoroutineScope(
                    kotlinx.coroutines.Dispatchers.IO + kotlinx.coroutines.SupervisorJob()
                ).also {
                    watchdogScope = it
                    ownsWatchdogScope = true
                }
            scanRetryJob = scope.launch {
                kotlinx.coroutines.delay(delayMs)
                if (!scanningDesired || txRxRole == TxRxRole.TX_ONLY) return@launch
                val sc = scanner ?: return@launch
                runCatching {
                    sc.stopScan(scanCallback)
                    scanStartsCount++
                    sc.startScan(buildScanFilters(), buildScanSettings(), scanCallback)
                    lastScanRxEpochMs = System.currentTimeMillis()
                    Log.i(TAG, "ScanCallback reintentado tras ${delayMs}ms (restart #$scanStartsCount)")
                }.onFailure { ex ->
                    scanFailuresCount++
                    val failure = "SCAN_RETRY_THREW: ${ex.message}"
                    lastScanFailure = failure
                    Log.e(TAG, failure, ex)
                }
            }
        }
    }
}
