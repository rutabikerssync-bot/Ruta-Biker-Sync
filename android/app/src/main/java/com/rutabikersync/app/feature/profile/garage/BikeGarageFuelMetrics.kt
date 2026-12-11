package com.rutabikersync.app.feature.profile.garage

import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.roundToInt

enum class FuelLevelState {
    NO_DATA,
    PARTIAL_UNKNOWN,
    NEEDS_RECALIBRATION,
    OK,
    LOW,
    RESERVE
}

data class FuelEvaluation(
    val levelState: FuelLevelState,
    val remainingLiters: Double? = null,
    val remainingPct: Int? = null,
    val rangeMinKm: Int? = null,
    val rangeMaxKm: Int? = null,
    val effectiveKmPerLiter: Double,
    val isMeasuredConsumption: Boolean,
    val kmSinceLastRefuel: Int? = null,
    val lastPartialLiters: Double? = null,
    val alertMessage: String? = null
)

/**
 * Calculos puros de combustible estimado, rango de autonomia y aviso de reserva.
 * Solo estima nivel absoluto cuando el ultimo tanqueo fue lleno (anclado en tankCapacityLiters).
 */
object BikeGarageFuelMetrics {
    const val DEFAULT_TANK_CAPACITY_LITERS = 14.0
    const val DEFAULT_KM_PER_LITER = 30.0
    const val DEFAULT_RESERVE_THRESHOLD_PCT = 25
    const val MIN_REALISTIC_KM_PER_LITER = 5.0
    const val MAX_REALISTIC_KM_PER_LITER = 100.0
    private const val RANGE_VARIANCE = 0.12

    fun evaluate(state: BikeGarageState): FuelEvaluation {
        val spec = state.fuelTank
        val capacity = spec.tankCapacityLiters.coerceAtLeast(1.0)
        val effectiveKmPerL = (spec.measuredKmPerLiter ?: spec.configuredKmPerLiter)
            .coerceIn(MIN_REALISTIC_KM_PER_LITER, MAX_REALISTIC_KM_PER_LITER)
        val isMeasured = spec.measuredKmPerLiter != null
        val reservePct = spec.reserveThresholdPct.coerceIn(15, 40)

        val lastRefuelOdo = spec.lastRefuelOdometerKm
            ?: return FuelEvaluation(
                levelState = FuelLevelState.NO_DATA,
                effectiveKmPerLiter = effectiveKmPerL,
                isMeasuredConsumption = isMeasured
            )

        if (state.odometerKm < lastRefuelOdo) {
            return FuelEvaluation(
                levelState = FuelLevelState.NEEDS_RECALIBRATION,
                effectiveKmPerLiter = effectiveKmPerL,
                isMeasuredConsumption = isMeasured
            )
        }

        val deltaKm = state.odometerKm - lastRefuelOdo

        if (!spec.lastRefuelWasFull) {
            return FuelEvaluation(
                levelState = FuelLevelState.PARTIAL_UNKNOWN,
                effectiveKmPerLiter = effectiveKmPerL,
                isMeasuredConsumption = isMeasured,
                kmSinceLastRefuel = deltaKm,
                lastPartialLiters = spec.lastRefuelLiters
            )
        }

        // Tanqueo lleno: ancla siempre en tankCapacityLiters (100%), independiente de litros cargados.
        val consumedLiters = deltaKm.toDouble() / effectiveKmPerL
        val remainingLiters = (capacity - consumedLiters).coerceIn(0.0, capacity)
        val remainingPct = ((remainingLiters / capacity) * 100.0).roundToInt().coerceIn(0, 100)

        val centralRangeKm = remainingLiters * effectiveKmPerL
        val rangeMinKm = floorTo5(centralRangeKm * (1.0 - RANGE_VARIANCE))
        val rangeMaxKm = ceilTo5(centralRangeKm * (1.0 + RANGE_VARIANCE))

        val (levelState, alertMessage) = when {
            remainingPct <= reservePct ->
                FuelLevelState.RESERVE to "¡Reserva estimada! Carga combustible pronto."
            remainingPct <= reservePct + 10 ->
                FuelLevelState.LOW to "Combustible bajo (estimado). Planifica cargar pronto."
            else ->
                FuelLevelState.OK to null
        }

        return FuelEvaluation(
            levelState = levelState,
            remainingLiters = remainingLiters,
            remainingPct = remainingPct,
            rangeMinKm = rangeMinKm,
            rangeMaxKm = rangeMaxKm,
            effectiveKmPerLiter = effectiveKmPerL,
            isMeasuredConsumption = isMeasured,
            kmSinceLastRefuel = deltaKm,
            alertMessage = alertMessage
        )
    }

    private fun floorTo5(value: Double): Int {
        if (value <= 0.0) return 0
        return (floor(value / 5.0).toInt() * 5).coerceAtLeast(0)
    }

    private fun ceilTo5(value: Double): Int {
        if (value <= 0.0) return 0
        return (ceil(value / 5.0).toInt() * 5).coerceAtLeast(0)
    }
}
