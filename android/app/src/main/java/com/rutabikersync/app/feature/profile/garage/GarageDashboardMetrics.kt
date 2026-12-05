package com.rutabikersync.app.feature.profile.garage

import kotlin.math.roundToInt

/**
 * Vista enriquecida de un componente del Garage para el dashboard de anillos %,
 * la línea de tiempo de próximos mantenimientos y la ficha individual.
 */
data class GarageComponentInsight(
    val id: String,
    val title: String,
    val shortTitle: String,
    val status: GarageStatus,
    val lifeRemainingPct: Int,
    val changeProbabilityPct: Int,
    val currentOdometerKm: Int,
    val lastServiceKm: Int?,
    val nextServiceKm: Int?,
    val intervalLabel: String,
    val remainingLabel: String,
    val summary: String,
    val technicalDescription: String
)

/**
 * Cálculos puros de vida útil restante (%), prioridad de mantenimiento y descripciones
 * técnicas para motocicletas sobre el estado real de [BikeGarageState].
 */
object GarageDashboardMetrics {

    private const val TIRE_NEW_TREAD_MM = 5.5
    private const val TIRE_MIN_TREAD_MM = 1.6

    fun buildInsights(
        state: BikeGarageState,
        evaluations: List<ComponentEvaluation>
    ): List<GarageComponentInsight> {
        return evaluations.map { eval -> buildInsight(state, eval) }
    }

    /**
     * Ordena por urgencia real: primero menor vida útil restante (%), luego críticos/próximos.
     */
    fun sortByPriority(insights: List<GarageComponentInsight>): List<GarageComponentInsight> {
        return insights.sortedWith(
            compareBy<GarageComponentInsight> { it.lifeRemainingPct }
                .thenByDescending {
                    when (it.status) {
                        GarageStatus.CRITICAL -> 2
                        GarageStatus.WARNING -> 1
                        GarageStatus.OK -> 0
                    }
                }
                .thenBy { it.title }
        )
    }

    fun buildInsight(
        state: BikeGarageState,
        eval: ComponentEvaluation
    ): GarageComponentInsight {
        val odo = state.odometerKm
        val (lastKm, intervalKm, intervalDays) = extractSpecMeta(state, eval.id)
        val lifePct = computeLifeRemainingPct(state, eval, intervalKm, intervalDays)
        val nextKm = when {
            eval.kmRemaining != null -> (odo + eval.kmRemaining).coerceAtLeast(odo)
            lastKm != null && intervalKm != null && intervalKm > 0 -> lastKm + intervalKm
            else -> null
        }
        val intervalLabel = when {
            intervalKm != null && intervalKm > 0 -> "${formatKm(intervalKm)} km"
            intervalDays != null && intervalDays > 0 -> "$intervalDays días"
            else -> "Según desgaste"
        }
        val remainingLabel = when {
            eval.kmRemaining != null && eval.kmRemaining <= 0 -> "Vencido (${formatKm(-eval.kmRemaining)} km)"
            eval.kmRemaining != null -> "Faltan ${formatKm(eval.kmRemaining)} km"
            eval.daysRemaining != null && eval.daysRemaining <= 0L -> "Vencido"
            eval.daysRemaining != null -> "Faltan ${eval.daysRemaining} d"
            else -> eval.status.label
        }

        return GarageComponentInsight(
            id = eval.id,
            title = eval.title,
            shortTitle = shortTitleFor(eval.id, eval.title),
            status = eval.status,
            lifeRemainingPct = lifePct,
            changeProbabilityPct = (100 - lifePct).coerceIn(0, 100),
            currentOdometerKm = odo,
            lastServiceKm = lastKm,
            nextServiceKm = nextKm,
            intervalLabel = intervalLabel,
            remainingLabel = remainingLabel,
            summary = eval.summary,
            technicalDescription = descriptionFor(eval.id)
        )
    }

    private fun computeLifeRemainingPct(
        state: BikeGarageState,
        eval: ComponentEvaluation,
        intervalKm: Int?,
        intervalDays: Int?
    ): Int {
        if (eval.id == "tire_front" || eval.id == "tire_rear") {
            val tire = if (eval.id == "tire_front") state.frontTire else state.rearTire
            val treadRatio = ((tire.treadDepthMm - TIRE_MIN_TREAD_MM) /
                (TIRE_NEW_TREAD_MM - TIRE_MIN_TREAD_MM)).coerceIn(0.0, 1.0)
            val daysRatio = if (eval.daysRemaining != null) {
                (eval.daysRemaining.toDouble() / 1825.0).coerceIn(0.0, 1.0)
            } else {
                1.0
            }
            return (minOf(treadRatio, daysRatio) * 100.0).roundToInt().coerceIn(0, 100)
        }

        val kmRatio = if (eval.kmRemaining != null && intervalKm != null && intervalKm > 0) {
            (eval.kmRemaining.toDouble() / intervalKm.toDouble()).coerceIn(0.0, 1.0)
        } else {
            null
        }
        val dayRatio = if (eval.daysRemaining != null && intervalDays != null && intervalDays > 0) {
            (eval.daysRemaining.toDouble() / intervalDays.toDouble()).coerceIn(0.0, 1.0)
        } else {
            null
        }

        val ratio = when {
            kmRatio != null && dayRatio != null -> minOf(kmRatio, dayRatio)
            kmRatio != null -> kmRatio
            dayRatio != null -> dayRatio
            else -> when (eval.status) {
                GarageStatus.OK -> 0.85
                GarageStatus.WARNING -> 0.35
                GarageStatus.CRITICAL -> 0.05
            }
        }
        return (ratio * 100.0).roundToInt().coerceIn(0, 100)
    }

    private fun extractSpecMeta(
        state: BikeGarageState,
        id: String
    ): Triple<Int?, Int?, Int?> = when (id) {
        "tire_front" -> Triple(state.frontTire.mountedKm, null, 1825)
        "tire_rear" -> Triple(state.rearTire.mountedKm, null, 1825)
        "brake_front" -> Triple(state.frontBrakePad.lastChangeKm, state.frontBrakePad.intervalKm, null)
        "brake_rear" -> Triple(state.rearBrakePad.lastChangeKm, state.rearBrakePad.intervalKm, null)
        "engine_oil" -> Triple(state.engineOil.lastChangeKm, state.engineOil.intervalKm, state.engineOil.intervalDays)
        "oil_filter" -> Triple(state.oilFilter.lastChangeKm, state.oilFilter.intervalKm, state.oilFilter.intervalDays)
        "air_filter" -> Triple(state.airFilter.lastServiceKm, state.airFilter.intervalKm, state.airFilter.intervalDays)
        "fuel_filter" -> Triple(state.fuelFilter.lastChangeKm, state.fuelFilter.intervalKm, state.fuelFilter.intervalDays)
        "chain_lube" -> Triple(state.driveChain.lastLubeKm, state.driveChain.lubeIntervalKm, null)
        "chain_kit" -> Triple(state.driveChain.lastKitChangeKm, state.driveChain.kitIntervalKm, null)
        "spark_plug" -> Triple(state.sparkPlug.lastChangeKm, state.sparkPlug.intervalKm, null)
        "bearings" -> Triple(state.bearings.lastChangeKm, state.bearings.intervalKm, null)
        "brake_fluid" -> Triple(null, null, state.brakeFluid.intervalDays)
        "battery" -> Triple(null, null, 730)
        "coolant" -> Triple(state.coolant.lastChangeKm, state.coolant.intervalKm, state.coolant.intervalDays)
        else -> Triple(null, null, null)
    }

    private fun shortTitleFor(id: String, fallback: String): String = when (id) {
        "tire_front" -> "Llanta Del."
        "tire_rear" -> "Llanta Tras."
        "brake_front" -> "Freno Del."
        "brake_rear" -> "Freno Tras."
        "engine_oil" -> "Aceite Motor"
        "oil_filter" -> "Filtro Aceite"
        "air_filter" -> "Filtro Aire"
        "fuel_filter" -> "Filtro Gas."
        "chain_lube" -> "Engrase Cad."
        "chain_kit" -> "Kit Arrastre"
        "spark_plug" -> "Bujías"
        "bearings" -> "Rodamientos"
        "brake_fluid" -> "Líq. Frenos"
        "battery" -> "Batería"
        "coolant" -> "Refrigerante"
        else -> fallback
    }

    private fun descriptionFor(id: String): String = when (id) {
        "tire_front", "tire_rear" ->
            "Mantener la presión (PSI) y la profundidad de dibujo adecuadas evita derrapes, reduce la distancia de frenado y previene desgaste prematuro."
        "brake_front", "brake_rear" ->
            "Las pastillas en buen estado garantizan frenado progresivo y evitan rayar el disco. Revisa el grosor antes de cada rodada larga."
        "engine_oil" ->
            "El aceite lubrica, enfría y limpia el motor y el embrague húmedo (JASO MA/MA2). Cambiarlo a tiempo alarga drásticamente la vida útil del motor."
        "oil_filter" ->
            "Retiene virutas metálicas e impurezas del aceite para que no desgasten cilindros, árbol de levas ni rodamientos internos."
        "air_filter" ->
            "Un filtro de aire limpio protege el motor contra polvo y arena y mantiene la mezcla aire-combustible eficiente para ahorrar gasolina."
        "fuel_filter" ->
            "Impide que sedimentos del tanque obstruyan inyectores o carburador, evitando tirones y pérdida de potencia en carretera."
        "chain_lube" ->
            "Limpiar y lubricar la cadena cada 400–600 km (o tras lluvia) reduce fricción, ruido y duplica la vida del kit de arrastre."
        "chain_kit" ->
            "Transmite toda la potencia del motor a la rueda trasera. Un kit desgastado puede saltar dientes o romperse en plena marcha."
        "spark_plug" ->
            "Una bujía en buen estado asegura arranque rápido en frío, combustión estable y menor consumo de combustible."
        "bearings" ->
            "Los rodamientos de rueda y dirección absorben cargas e impactos. Si tienen holgura o ruido, comprometen la estabilidad en curva."
        "brake_fluid" ->
            "El líquido DOT absorbe humedad con el tiempo, reduciendo su punto de ebullición y causando tacto esponjoso en frenadas exigentes."
        "battery" ->
            "Controlar el voltaje y la edad de la batería evita quedarse varado en carretera y protege el regulador y el sistema de arranque."
        "coolant" ->
            "El refrigerante regula la temperatura del motor en tráfico y montaña y previene corrosión interna en radiador y bomba de agua."
        else ->
            "Mantener este componente al día protege la seguridad y el rendimiento de tu motocicleta."
    }

    private fun formatKm(km: Int): String = "%,d".format(km)
}
