package com.rutabikersync.app.feature.profile.garage

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class GarageDashboardMetricsTest {

    @Test
    fun `calcula vida util restante y probabilidad de cambio para componentes al dia y vencidos`() {
        val stateWithChain = BikeGarageState(
            odometerKm = 15_500,
            engineOil = EngineOilSpec(lastChangeKm = 14_000, intervalKm = 3_000),
            driveChain = DriveChainSpec(lastLubeKm = 14_500, lubeIntervalKm = 500)
        )

        val oilEval = ComponentEvaluation(
            id = "engine_oil",
            title = "Aceite de Motor",
            status = GarageStatus.OK,
            kmRemaining = 1_500,
            summary = "Faltan 1500 km"
        )
        val chainEval = ComponentEvaluation(
            id = "chain_lube",
            title = "Engrase de Cadena",
            status = GarageStatus.CRITICAL,
            kmRemaining = -500,
            summary = "Vencido"
        )

        val oilInsight = GarageDashboardMetrics.buildInsight(stateWithChain, oilEval)
        val chainInsight = GarageDashboardMetrics.buildInsight(stateWithChain, chainEval)

        assertEquals(50, oilInsight.lifeRemainingPct)
        assertEquals(50, oilInsight.changeProbabilityPct)
        assertEquals(17_000, oilInsight.nextServiceKm)

        assertEquals(0, chainInsight.lifeRemainingPct)
        assertEquals(100, chainInsight.changeProbabilityPct)
        assertTrue(chainInsight.remainingLabel.startsWith("Vencido"))

        val ordered = GarageDashboardMetrics.sortByPriority(listOf(oilInsight, chainInsight))
        assertEquals("chain_lube", ordered.first().id)
        assertEquals("engine_oil", ordered.last().id)
    }

    @Test
    fun `ExpenseCategory incluye FUEL para tanqueos de combustible`() {
        assertEquals("Combustible / Tanqueo", ExpenseCategory.FUEL.label)
    }
}
