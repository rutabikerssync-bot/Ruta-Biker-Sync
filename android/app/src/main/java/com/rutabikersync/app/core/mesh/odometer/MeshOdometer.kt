package com.rutabikersync.app.core.mesh.odometer

import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Odómetro de rodada (GPS) + métrica de malla (anti-cheat).
 *
 * Reglas:
 * 1. **Kilometraje personal (total):** acumula distancia GPS real siempre que haya movimiento válido,
 *    incluso en rodada en solitario o sin peers detectados. Esta métrica alimenta Bitácora/Garage/Expediente.
 * 2. **Kilometraje de malla (mesh):** acumula **solo** cuando hay convoy activo (heartbeat de peer dentro
 *    de [heartbeatTimeoutMs] o `peerHeartbeatChecker` positivo). Se congela por aislamiento y se reanuda
 *    desde la nueva posición (anti-cheat: nunca suma retroactivo el tramo aislado).
 * 3. **Parada en convoy:** con heartbeats activos pero sin movimiento real (< [minMovementThresholdMeters])
 *    no se acumula distancia.
 * 4. **Privacidad:** solo calcula distancia escalar (m/km). Jamás almacena/transmite coordenadas GPS.
 */
class MeshOdometer(
    val heartbeatTimeoutMs: Long = DEFAULT_HEARTBEAT_TIMEOUT_MS,
    val minMovementThresholdMeters: Double = DEFAULT_MIN_MOVEMENT_METERS
) {

    private val lock = Any()

    @Volatile
    private var lastGpsLat: Double? = null

    @Volatile
    private var lastGpsLon: Double? = null

    @Volatile
    private var lastPeerHeartbeatEpochMs: Long = 0L

    @Volatile
    private var _totalAccumulatedMeters: Double = 0.0

    @Volatile
    private var _meshAccumulatedMeters: Double = 0.0

    @Volatile
    private var _isFrozen: Boolean = true

    @Volatile
    var isolatedCount: Int = 0
        private set

    @Volatile
    var reconnectCount: Int = 0
        private set

    /**
     * Proveedor externo opcional para verificar si la malla tiene peers activos
     * (p. ej. consultando directamente [com.rutabikersync.app.core.mesh.MeshRelayEngine.hasActivePeerWithin]).
     */
    var peerHeartbeatChecker: ((nowMs: Long) -> Boolean)? = null

    /**
     * Distancia GPS personal total acumulada en metros (incluye solitario).
     */
    val totalAccumulatedMeters: Double
        get() = _totalAccumulatedMeters

    /**
     * Distancia GPS personal total acumulada en kilómetros (incluye solitario).
     */
    val totalAccumulatedKm: Double
        get() = _totalAccumulatedMeters / 1000.0

    /**
     * Distancia acumulada en metros SOLO con presencia de malla confirmada (anti-cheat convoy).
     */
    val meshAccumulatedMeters: Double
        get() = _meshAccumulatedMeters

    /**
     * Distancia acumulada en kilómetros SOLO con presencia de malla confirmada (anti-cheat convoy).
     */
    val meshAccumulatedKm: Double
        get() = _meshAccumulatedMeters / 1000.0

    /**
     * Indica si la acumulación de km de malla está congelada por ausencia de otros nodos.
     * El kilometraje personal total NO se congela.
     */
    val isFrozen: Boolean
        get() = _isFrozen

    /**
     * Notifica al odómetro la recepción de un heartbeat emitido por un compañero ([peerShortId]).
     * Actualiza la ventana de presencia y descongela el odómetro si estaba aislado.
     */
    fun onPeerHeartbeatReceived(
        peerShortId: UShort,
        nowMs: Long = System.currentTimeMillis()
    ) {
        synchronized(lock) {
            lastPeerHeartbeatEpochMs = nowMs
            if (_isFrozen) {
                _isFrozen = false
                reconnectCount++
            }
        }
    }

    /**
     * Evalúa si el convoy se encuentra actualmente activo según la ventana de tiempo transcurrida
     * desde el último heartbeat recibido de un peer.
     */
    fun isConvoyActive(nowMs: Long = System.currentTimeMillis()): Boolean {
        val checker = peerHeartbeatChecker
        if (checker != null) {
            return checker.invoke(nowMs)
        }
        val elapsed = (nowMs - lastPeerHeartbeatEpochMs).coerceAtLeast(0L)
        return lastPeerHeartbeatEpochMs > 0L && elapsed <= heartbeatTimeoutMs
    }

    /**
     * Procesa una actualización de coordenadas GPS locales.
     *
     * @return Metros acumulados al total personal en este paso (0.0 si quieto/primera lectura/jitter).
     *         El acumulado de malla se actualiza internamente solo con convoy activo.
     */
    fun onLocationUpdate(
        latitude: Double,
        longitude: Double,
        nowMs: Long = System.currentTimeMillis()
    ): Double {
        if (!latitude.isFinite() || !longitude.isFinite()) return 0.0
        synchronized(lock) {
            val convoyActive = isConvoyActive(nowMs)

            if (!convoyActive) {
                if (!_isFrozen) {
                    _isFrozen = true
                    isolatedCount++
                }
            } else if (_isFrozen) {
                _isFrozen = false
                reconnectCount++
            }

            val prevLat = lastGpsLat
            val prevLon = lastGpsLon

            // Primer punto de lectura GPS dentro de la rodada
            if (prevLat == null || prevLon == null) {
                lastGpsLat = latitude
                lastGpsLon = longitude
                return 0.0
            }

            // Calcular distancia geodésica mediante fórmula del Semiverseno (Haversine)
            val distanceMeters = haversineDistanceMeters(prevLat, prevLon, latitude, longitude)

            // Parada / jitter GPS (< umbral): no acumula ni actualiza ancla
            if (distanceMeters < minMovementThresholdMeters) {
                return 0.0
            }

            // Movimiento real: siempre suma al total personal; suma a malla solo con convoy activo.
            _totalAccumulatedMeters += distanceMeters
            if (convoyActive) {
                _meshAccumulatedMeters += distanceMeters
            }
            lastGpsLat = latitude
            lastGpsLon = longitude
            return distanceMeters
        }
    }

    /**
     * Reinicia las métricas del odómetro a cero.
     */
    fun reset() {
        synchronized(lock) {
            lastGpsLat = null
            lastGpsLon = null
            lastPeerHeartbeatEpochMs = 0L
            _totalAccumulatedMeters = 0.0
            _meshAccumulatedMeters = 0.0
            _isFrozen = true
            isolatedCount = 0
            reconnectCount = 0
        }
    }

    companion object {
                /** Ventana maxima de tolerancia sin heartbeats antes de congelar el odometro de malla (30 segundos).
         *  Evita falsos cortes por perdidas breves/espaciado de heartbeats en ruta. */
        const val DEFAULT_HEARTBEAT_TIMEOUT_MS: Long = 30_000L

        /** Umbral mínimo de movimiento para descartar ruido GPS o paradas en semáforos (3 metros) */
        const val DEFAULT_MIN_MOVEMENT_METERS: Double = 3.0

        /**
         * Calcula la distancia sobre el elipsoide terrestre entre dos coordenadas geográficas
         * utilizando la fórmula de Haversine.
         */
        fun haversineDistanceMeters(
            lat1: Double,
            lon1: Double,
            lat2: Double,
            lon2: Double
        ): Double {
            val r = 6371000.0 // Radio medio de la Tierra en metros
            val dLat = Math.toRadians(lat2 - lat1)
            val dLon = Math.toRadians(lon2 - lon1)
            val a = (sin(dLat / 2.0).let { it * it } +
                    cos(Math.toRadians(lat1)) * cos(Math.toRadians(lat2)) *
                    sin(dLon / 2.0).let { it * it }).coerceIn(0.0, 1.0)
            val c = 2.0 * atan2(sqrt(a), sqrt(1.0 - a))
            return r * c
        }
    }
}
