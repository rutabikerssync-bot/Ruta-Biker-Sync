package com.rutabikersync.app.feature.profile.garage

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BikeGarageFuelMetricsTest {

    @Test
    fun `T1 sin tanqueos previos retorna NO_DATA sin porcentaje ni aviso`() {
        val state = BikeGarageState(odometerKm = 500)

        val eval = BikeGarageFuelMetrics.evaluate(state)

        assertEquals(FuelLevelState.NO_DATA, eval.levelState)
        assertNull(eval.remainingLiters)
        assertNull(eval.remainingPct)
        assertNull(eval.rangeMinKm)
        assertNull(eval.rangeMaxKm)
        assertNull(eval.alertMessage)
    }

    @Test
    fun `T2 tanqueo lleno ancla en capacidad total y calcula litros porcentaje y rango con tolerancia`() {
        val repo = BikeGarageRepository(context = null, todayProvider = { 20_000L })
        val initial = BikeGarageState(
            odometerKm = 1_000,
            fuelTank = FuelTankSpec(
                tankCapacityLiters = 14.0,
                configuredKmPerLiter = 30.0,
                reserveThresholdPct = 25
            )
        )

        // Carga 10.0 L con tanque lleno (habia ~4 L previos): debe anclar en 14.0 L, no en 10.0 L
        val afterRefuel = repo.recordRefuel(
            state = initial,
            liters = 10.0,
            amountUsd = 10.0,
            isFullTank = true,
            note = "Estacion central"
        )
        val afterRide = afterRefuel.copy(odometerKm = 1_150) // +150 km -> consume 5.0 L

        val eval = BikeGarageFuelMetrics.evaluate(afterRide)

        assertEquals(FuelLevelState.OK, eval.levelState)
        assertEquals(9.0, eval.remainingLiters!!, 0.01)
        assertEquals(64, eval.remainingPct)
        assertEquals(235, eval.rangeMinKm)
        assertEquals(305, eval.rangeMaxKm)
        assertEquals(150, eval.kmSinceLastRefuel)
        assertNull(eval.alertMessage)
    }

    @Test
    fun `T3 carga parcial retorna PARTIAL_UNKNOWN sin porcentaje ni alerta falsa`() {
        val repo = BikeGarageRepository(context = null, todayProvider = { 20_000L })
        val initial = BikeGarageState(
            odometerKm = 1_200,
            fuelTank = FuelTankSpec(
                tankCapacityLiters = 14.0,
                configuredKmPerLiter = 30.0
            )
        )

        val afterPartial = repo.recordRefuel(
            state = initial,
            liters = 5.0,
            amountUsd = 5.0,
            isFullTank = false,
            note = "Carga rapida"
        )
        val afterRide = afterPartial.copy(odometerKm = 1_245)

        val eval = BikeGarageFuelMetrics.evaluate(afterRide)

        assertEquals(FuelLevelState.PARTIAL_UNKNOWN, eval.levelState)
        assertNull(eval.remainingLiters)
        assertNull(eval.remainingPct)
        assertNull(eval.rangeMinKm)
        assertNull(eval.rangeMaxKm)
        assertNull(eval.alertMessage)
        assertEquals(5.0, eval.lastPartialLiters!!, 0.01)
        assertEquals(45, eval.kmSinceLastRefuel)
    }

    @Test
    fun `T4 umbral de reserva conservador 25 por ciento dispara RESERVE y banda 26 a 35 dispara LOW`() {
        val base = BikeGarageState(
            odometerKm = 1_000,
            fuelTank = FuelTankSpec(
                tankCapacityLiters = 14.0,
                configuredKmPerLiter = 30.0,
                reserveThresholdPct = 25,
                lastRefuelOdometerKm = 1_000,
                lastRefuelWasFull = true,
                lastRefuelLiters = 14.0
            )
        )

        // +300 km -> 10.0 L consumidos -> 4.0 L restantes (~29%) -> LOW
        val lowEval = BikeGarageFuelMetrics.evaluate(base.copy(odometerKm = 1_300))
        assertEquals(FuelLevelState.LOW, lowEval.levelState)
        assertEquals(29, lowEval.remainingPct)
        assertNotNull(lowEval.alertMessage)
        assertTrue(lowEval.alertMessage!!.contains("estimado", ignoreCase = true))

        // +315 km -> 10.5 L consumidos -> 3.5 L restantes (25%) -> RESERVE
        val reserveEval = BikeGarageFuelMetrics.evaluate(base.copy(odometerKm = 1_315))
        assertEquals(FuelLevelState.RESERVE, reserveEval.levelState)
        assertEquals(25, reserveEval.remainingPct)
        assertNotNull(reserveEval.alertMessage)
        assertTrue(reserveEval.alertMessage!!.contains("Reserva", ignoreCase = true))

        // +450 km -> 15.0 L consumidos (> 14 L capacidad) -> clamp 0.0 L (0%) -> RESERVE
        val emptyEval = BikeGarageFuelMetrics.evaluate(base.copy(odometerKm = 1_450))
        assertEquals(FuelLevelState.RESERVE, emptyEval.levelState)
        assertEquals(0.0, emptyEval.remainingLiters!!, 0.01)
        assertEquals(0, emptyEval.remainingPct)
        assertEquals(0, emptyEval.rangeMinKm)
        assertEquals(0, emptyEval.rangeMaxKm)
    }

    @Test
    fun `T5 dos tanqueos llenos consecutivos calculan rendimiento real y prevalece sobre el configurado`() {
        val repo = BikeGarageRepository(context = null, todayProvider = { 20_000L })
        val initial = BikeGarageState(
            odometerKm = 1_000,
            fuelTank = FuelTankSpec(
                tankCapacityLiters = 14.0,
                configuredKmPerLiter = 30.0
            )
        )

        val full1 = repo.recordRefuel(initial, liters = 12.0, amountUsd = 12.0, isFullTank = true)
        assertNull(full1.fuelTank.measuredKmPerLiter)

        val full2 = repo.recordRefuel(
            state = full1.copy(odometerKm = 1_220), // +220 km
            liters = 10.0,                           // 220 / 10 = 22.0 km/L real
            amountUsd = 10.0,
            isFullTank = true
        )

        assertNotNull(full2.fuelTank.measuredKmPerLiter)
        assertEquals(22.0, full2.fuelTank.measuredKmPerLiter!!, 0.01)

        val eval = BikeGarageFuelMetrics.evaluate(full2.copy(odometerKm = 1_330)) // +110 km -> 5.0 L consumidos
        assertTrue(eval.isMeasuredConsumption)
        assertEquals(22.0, eval.effectiveKmPerLiter, 0.01)
        assertEquals(9.0, eval.remainingLiters!!, 0.01)
    }

    @Test
    fun `T6 carga parcial intermedia se suma al calcular rendimiento real en el siguiente lleno`() {
        val repo = BikeGarageRepository(context = null, todayProvider = { 20_000L })
        val initial = BikeGarageState(
            odometerKm = 1_000,
            fuelTank = FuelTankSpec(tankCapacityLiters = 14.0, configuredKmPerLiter = 30.0)
        )

        val full1 = repo.recordRefuel(initial, liters = 14.0, amountUsd = 14.0, isFullTank = true)
        val partial = repo.recordRefuel(
            state = full1.copy(odometerKm = 1_100),
            liters = 4.0,
            amountUsd = 4.0,
            isFullTank = false
        )
        val full2 = repo.recordRefuel(
            state = partial.copy(odometerKm = 1_240), // delta total 240 km / (4 + 6 L) = 24.0 km/L
            liters = 6.0,
            amountUsd = 6.0,
            isFullTank = true
        )

        assertNotNull(full2.fuelTank.measuredKmPerLiter)
        assertEquals(24.0, full2.fuelTank.measuredKmPerLiter!!, 0.01)
        assertEquals(0.0, full2.fuelTank.litersSinceLastFullRefuel, 0.001)
    }

    @Test
    fun `T7 odometro menor al ultimo tanqueo pasa a NEEDS_RECALIBRATION sin mostrar 100 por ciento falso`() {
        val state = BikeGarageState(
            odometerKm = 200,
            fuelTank = FuelTankSpec(
                tankCapacityLiters = 14.0,
                configuredKmPerLiter = 30.0,
                lastRefuelOdometerKm = 1_500,
                lastRefuelWasFull = true,
                lastRefuelLiters = 12.0
            )
        )

        val eval = BikeGarageFuelMetrics.evaluate(state)

        assertEquals(FuelLevelState.NEEDS_RECALIBRATION, eval.levelState)
        assertNull(eval.remainingLiters)
        assertNull(eval.remainingPct)
        assertNull(eval.rangeMinKm)
        assertNull(eval.rangeMaxKm)
        assertNull(eval.alertMessage)
    }

    @Test
    fun `T8 rendimiento real fuera de rango realista se ignora y conserva el configurado`() {
        val repo = BikeGarageRepository(context = null, todayProvider = { 20_000L })
        val initial = BikeGarageState(
            odometerKm = 1_000,
            fuelTank = FuelTankSpec(tankCapacityLiters = 14.0, configuredKmPerLiter = 30.0)
        )

        val full1 = repo.recordRefuel(initial, liters = 12.0, amountUsd = 12.0, isFullTank = true)
        // Error de dedo: 0.1 L para 200 km -> 2000 km/L (fuera de 5..100 km/L)
        val full2 = repo.recordRefuel(
            state = full1.copy(odometerKm = 1_200),
            liters = 0.1,
            amountUsd = 1.0,
            isFullTank = true
        )

        assertNull(full2.fuelTank.measuredKmPerLiter)
        val eval = BikeGarageFuelMetrics.evaluate(full2)
        assertFalse(eval.isMeasuredConsumption)
        assertEquals(30.0, eval.effectiveKmPerLiter, 0.01)
    }

    @Test
    fun `T9 json legado v0_2_9 sin campo fuelTank deserializa limpio a NO_DATA`() {
        val legacyJson = """
            {
              "odometerKm": 4200,
              "odometerStartKm": 4000,
              "coolingType": "AIR_OIL",
              "faults": [],
              "expenses": []
            }
        """.trimIndent()

        val parser = Json {
            ignoreUnknownKeys = true
            encodeDefaults = true
        }

        val decoded = parser.decodeFromString<BikeGarageState>(legacyJson)
        val eval = BikeGarageFuelMetrics.evaluate(decoded)

        assertEquals(4200, decoded.odometerKm)
        assertEquals(FuelLevelState.NO_DATA, eval.levelState)
        assertNull(eval.remainingLiters)
        assertNull(eval.remainingPct)
        assertNull(eval.alertMessage)
    }
}
