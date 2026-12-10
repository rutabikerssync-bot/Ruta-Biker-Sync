package com.rutabikersync.app.feature.profile

import android.widget.Toast
import androidx.annotation.DrawableRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.rutabikersync.app.R
import com.rutabikersync.app.feature.profile.garage.BikeGarageFuelMetrics
import com.rutabikersync.app.feature.profile.garage.BikeGarageRepository
import com.rutabikersync.app.feature.profile.garage.BikeGarageState
import com.rutabikersync.app.feature.profile.garage.ComponentEvaluation
import com.rutabikersync.app.feature.profile.garage.CoolingType
import com.rutabikersync.app.feature.profile.garage.ExpenseCategory
import com.rutabikersync.app.feature.profile.garage.FaultStatus
import com.rutabikersync.app.feature.profile.garage.GarageComponentInsight
import com.rutabikersync.app.feature.profile.garage.GarageDashboardMetrics
import com.rutabikersync.app.feature.profile.garage.GarageStatus
import java.time.LocalDate
import java.util.Locale

@Composable
fun BikeGarageSection(
    state: BikeGarageState,
    repository: BikeGarageRepository,
    onStateChanged: (BikeGarageState) -> Unit
) {
    val context = LocalContext.current
    val evaluations = remember(state) { repository.evaluateAll(state) }
    val evalById = remember(evaluations) { evaluations.associateBy { it.id } }
    val insights = remember(state, evaluations) {
        GarageDashboardMetrics.buildInsights(state, evaluations)
    }
    val prioritizedInsights = remember(insights) {
        GarageDashboardMetrics.sortByPriority(insights)
    }
    val today = remember { LocalDate.now().toEpochDay() }

    var showOdometerDialog by remember { mutableStateOf(false) }
    var showChainResetDialog by remember { mutableStateOf(false) }
    var showFaultDialog by remember { mutableStateOf(false) }
    var showExpenseDialog by remember { mutableStateOf(false) }
    var showFuelDialog by remember { mutableStateOf(false) }
    var showFuelConfigDialog by remember { mutableStateOf(false) }
    val fuelEvaluation = remember(state) { BikeGarageFuelMetrics.evaluate(state) }
    var showOnlyOpenFaults by remember { mutableStateOf(false) }
    var showAllIndicators by remember { mutableStateOf(false) }
    var showAllTimeline by remember { mutableStateOf(false) }
    var showDetailedList by remember { mutableStateOf(false) }
    var selectedInsightId by remember { mutableStateOf<String?>(null) }
    var editingComponentId by remember { mutableStateOf<String?>(null) }
    val selectedInsight = remember(selectedInsightId, insights) {
        selectedInsightId?.let { id -> insights.firstOrNull { it.id == id } }
    }

    fun applyQuickMaintenance(componentId: String) {
        when (componentId) {
            "tire_front" -> onStateChanged(
                repository.saveState(state.copy(frontTire = state.frontTire.copy(mountedEpochDay = today, mountedKm = state.odometerKm, treadDepthMm = 5.5)))
            )
            "tire_rear" -> onStateChanged(
                repository.saveState(state.copy(rearTire = state.rearTire.copy(mountedEpochDay = today, mountedKm = state.odometerKm, treadDepthMm = 5.5)))
            )
            "brake_front" -> onStateChanged(
                repository.saveState(state.copy(frontBrakePad = state.frontBrakePad.copy(lastChangeKm = state.odometerKm, remainingLifePct = 100)))
            )
            "brake_rear" -> onStateChanged(
                repository.saveState(state.copy(rearBrakePad = state.rearBrakePad.copy(lastChangeKm = state.odometerKm, remainingLifePct = 100)))
            )
            "engine_oil" -> onStateChanged(
                repository.saveState(state.copy(engineOil = state.engineOil.copy(lastChangeKm = state.odometerKm, lastChangeEpochDay = today)))
            )
            "oil_filter" -> onStateChanged(
                repository.saveState(state.copy(oilFilter = state.oilFilter.copy(lastChangeKm = state.odometerKm, lastChangeEpochDay = today)))
            )
            "air_filter" -> onStateChanged(
                repository.saveState(state.copy(airFilter = state.airFilter.copy(lastServiceKm = state.odometerKm, lastServiceEpochDay = today)))
            )
            "fuel_filter" -> onStateChanged(
                repository.saveState(state.copy(fuelFilter = state.fuelFilter.copy(lastChangeKm = state.odometerKm, lastChangeEpochDay = today)))
            )
            "chain_lube" -> onStateChanged(
                repository.saveState(state.copy(driveChain = state.driveChain.copy(lastLubeKm = state.odometerKm)))
            )
            "chain_kit" -> { showChainResetDialog = true }
            "spark_plug" -> onStateChanged(
                repository.saveState(state.copy(sparkPlug = state.sparkPlug.copy(lastChangeKm = state.odometerKm)))
            )
            "bearings" -> onStateChanged(
                repository.saveState(state.copy(bearings = state.bearings.copy(lastChangeKm = state.odometerKm)))
            )
            "brake_fluid" -> onStateChanged(
                repository.saveState(state.copy(brakeFluid = state.brakeFluid.copy(lastChangeEpochDay = today)))
            )
            "battery" -> onStateChanged(
                repository.saveState(state.copy(battery = state.battery.copy(installedEpochDay = today, nominalVoltage = 12.8)))
            )
            "coolant" -> onStateChanged(
                repository.saveState(state.copy(coolant = state.coolant.copy(lastChangeKm = state.odometerKm, lastChangeEpochDay = today)))
            )
        }
        if (componentId != "chain_kit") {
            Toast.makeText(
                context,
                "Mantenimiento registrado en ${"%,d".format(state.odometerKm)} km",
                Toast.LENGTH_SHORT
            ).show()
        }
    }

    val okCount = evaluations.count { it.status == GarageStatus.OK }
    val warnCount = evaluations.count { it.status == GarageStatus.WARNING }
    val critCount = evaluations.count { it.status == GarageStatus.CRITICAL }

    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        // 1. Hero Dark Elite: Odómetro, Salud General y Semáforos
        val totalEval = evaluations.size.coerceAtLeast(1)
        val healthRatio = okCount.toFloat() / totalEval.toFloat()
        val healthPct = (healthRatio * 100).toInt()
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(18.dp))
                .background(
                    Brush.linearGradient(
                        listOf(
                            Color(0xFF1E2636).copy(alpha = 0.92f),
                            Color(0xFF111622).copy(alpha = 0.94f)
                        )
                    )
                )
                .border(
                    width = 1.2.dp,
                    brush = Brush.horizontalGradient(
                        listOf(Color(0xFFE5B869), Color(0xFF3B475C), Color(0xFFE5B869).copy(alpha = 0.6f))
                    ),
                    shape = RoundedCornerShape(18.dp)
                )
        ) {
            Image(
                painter = painterResource(id = R.drawable.garage_odometro_hero),
                contentDescription = "Garage Chopper Custom",
                contentScale = ContentScale.Crop,
                modifier = Modifier.matchParentSize()
            )
            Box(
                modifier = Modifier
                    .matchParentSize()
                    .background(
                        Brush.horizontalGradient(
                            listOf(
                                Color(0xD90E131D),
                                Color(0xB3121824),
                                Color(0x59121824)
                            )
                        )
                    )
            )
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Box(
                            modifier = Modifier
                                .size(46.dp)
                                .clip(CircleShape)
                                .background(
                                    Brush.radialGradient(
                                        listOf(Color(0xFFE5B869).copy(alpha = 0.28f), Color(0xFF141821))
                                    )
                                )
                                .border(1.2.dp, Color(0xFFE5B869).copy(alpha = 0.75f), CircleShape),
                            contentAlignment = Alignment.Center
                        ) {
                            Text(text = "🔧", fontSize = 20.sp)
                        }
                        Column {
                            Text(
                                text = "ODÓMETRO · GARAGE",
                                color = Color(0xFFCBD5E1),
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                                letterSpacing = 0.8.sp
                            )
                            Text(
                                text = "${state.odometerKm} km",
                                color = Color(0xFFE5B869),
                                fontSize = 25.sp,
                                fontWeight = FontWeight.ExtraBold
                            )
                        }
                    }
                    Surface(
                        onClick = { showOdometerDialog = true },
                        shape = RoundedCornerShape(10.dp),
                        color = Color(0xFFE5B869).copy(alpha = 0.16f),
                        border = BorderStroke(1.dp, Color(0xFFE5B869))
                    ) {
                        Text(
                            text = "Calibrar km",
                            color = Color(0xFFE5B869),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)
                        )
                    }
                }

                // Barra de salud mecánica global
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text(
                            text = "Estado general de la moto",
                            color = Color(0xFF94A3B8),
                            fontSize = 11.sp
                        )
                        Text(
                            text = "$healthPct% óptimo",
                            color = if (critCount > 0) Color(0xFFEF4444) else if (warnCount > 0) Color(0xFFF59E0B) else Color(0xFF34D399),
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold
                        )
                    }
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(7.dp)
                            .clip(RoundedCornerShape(4.dp))
                            .background(Color(0xFF0B0F17))
                            .border(1.dp, Color(0xFF283244), RoundedCornerShape(4.dp))
                    ) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth(healthRatio.coerceIn(0.05f, 1f))
                                .height(7.dp)
                                .clip(RoundedCornerShape(4.dp))
                                .background(
                                    Brush.horizontalGradient(
                                        if (critCount > 0) listOf(Color(0xFFF59E0B), Color(0xFFEF4444))
                                        else listOf(Color(0xFF34D399), Color(0xFFE5B869))
                                    )
                                )
                        )
                    }
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    SemaphorePill("🟢 $okCount Al día", Color(0xFF34D399), Modifier.weight(1f))
                    SemaphorePill("🟡 $warnCount Próximos", Color(0xFFF59E0B), Modifier.weight(1f))
                    SemaphorePill("🔴 $critCount Críticos", Color(0xFFEF4444), Modifier.weight(1f))
                }
            }
        }

        // 1.4 Nivel de Combustible estimado + aviso de reserva
        GarageFuelLevelCard(
            spec = state.fuelTank,
            evaluation = fuelEvaluation,
            onRefuelClick = { showFuelDialog = true },
            onConfigClick = { showFuelConfigDialog = true }
        )

        // 1.5 Dashboard de Indicadores con anillos % (0.2.8 Moto-Maintain)
        GarageIndicatorsDashboard(
            insights = prioritizedInsights,
            showAll = showAllIndicators,
            onToggleShowAll = { showAllIndicators = !showAllIndicators },
            onSelectComponent = { selectedInsightId = it.id }
        )

        // 1.6 Herramientas rápidas (Tanqueo, Gasto, Avería, Lista/Parametrizar)
        GarageQuickToolsGrid(
            showDetailedList = showDetailedList,
            onAddFuel = { showFuelDialog = true },
            onAddExpense = { showExpenseDialog = true },
            onAddFault = { showFaultDialog = true },
            onToggleDetailedList = { showDetailedList = !showDetailedList }
        )

        // 1.7 Línea de tiempo de Próximos Mantenimientos por prioridad
        GarageServiceTimeline(
            prioritizedInsights = prioritizedInsights,
            showAll = showAllTimeline,
            onToggleShowAll = { showAllTimeline = !showAllTimeline },
            onSelectComponent = { selectedInsightId = it.id }
        )

        if (showDetailedList) {
        // 2. Seguridad Crítica (Neumáticos y Frenos)
        GarageGroupCard(
            title = "🛡️ Seguridad Crítica (Neumáticos y Frenos)",
            bannerResId = R.drawable.garage_seguridad_critica
        ) {
            evalById["tire_front"]?.let { eval ->
                GarageComponentRow(
                    eval = eval,
                    actionLabel = "Renovar",
                    onEdit = { editingComponentId = eval.id },
                    onAction = {
                        onStateChanged(
                            repository.saveState(
                                state.copy(
                                    frontTire = state.frontTire.copy(
                                        mountedEpochDay = today,
                                        mountedKm = state.odometerKm,
                                        treadDepthMm = 5.5
                                    )
                                )
                            )
                        )
                    }
                )
            }
            evalById["tire_rear"]?.let { eval ->
                GarageComponentRow(
                    eval = eval,
                    actionLabel = "Renovar",
                    onEdit = { editingComponentId = eval.id },
                    onAction = {
                        onStateChanged(
                            repository.saveState(
                                state.copy(
                                    rearTire = state.rearTire.copy(
                                        mountedEpochDay = today,
                                        mountedKm = state.odometerKm,
                                        treadDepthMm = 6.0
                                    )
                                )
                            )
                        )
                    }
                )
            }
            evalById["brake_front"]?.let { eval ->
                GarageComponentRow(
                    eval = eval,
                    actionLabel = "Cambiar",
                    onEdit = { editingComponentId = eval.id },
                    onAction = {
                        onStateChanged(
                            repository.saveState(
                                state.copy(
                                    frontBrakePad = state.frontBrakePad.copy(
                                        lastChangeKm = state.odometerKm,
                                        remainingLifePct = 100
                                    )
                                )
                            )
                        )
                    }
                )
            }
            evalById["brake_rear"]?.let { eval ->
                GarageComponentRow(
                    eval = eval,
                    actionLabel = "Cambiar",
                    onEdit = { editingComponentId = eval.id },
                    onAction = {
                        onStateChanged(
                            repository.saveState(
                                state.copy(
                                    rearBrakePad = state.rearBrakePad.copy(
                                        lastChangeKm = state.odometerKm,
                                        remainingLifePct = 100
                                    )
                                )
                            )
                        )
                    }
                )
            }
        }

        // 3. Tren Motriz y Transmisión (incluye Filtro de Aceite, Aire y Gasolina)
        GarageGroupCard(
            title = "⚙️ Tren Motriz, Filtros y Transmisión",
            bannerResId = R.drawable.garage_tren_motriz
        ) {
            evalById["engine_oil"]?.let { eval ->
                GarageComponentRow(
                    eval = eval,
                    actionLabel = "Cambiar",
                    onEdit = { editingComponentId = eval.id },
                    onAction = {
                        onStateChanged(
                            repository.saveState(
                                state.copy(
                                    engineOil = state.engineOil.copy(
                                        lastChangeKm = state.odometerKm,
                                        lastChangeEpochDay = today
                                    )
                                )
                            )
                        )
                    }
                )
            }
            evalById["oil_filter"]?.let { eval ->
                GarageComponentRow(
                    eval = eval,
                    actionLabel = "Cambiar",
                    onEdit = { editingComponentId = eval.id },
                    onAction = {
                        onStateChanged(
                            repository.saveState(
                                state.copy(
                                    oilFilter = state.oilFilter.copy(
                                        lastChangeKm = state.odometerKm,
                                        lastChangeEpochDay = today
                                    )
                                )
                            )
                        )
                    }
                )
            }
            evalById["air_filter"]?.let { eval ->
                GarageComponentRow(
                    eval = eval,
                    actionLabel = "Servicio",
                    onEdit = { editingComponentId = eval.id },
                    onAction = {
                        onStateChanged(
                            repository.saveState(
                                state.copy(
                                    airFilter = state.airFilter.copy(
                                        lastServiceKm = state.odometerKm,
                                        lastServiceEpochDay = today
                                    )
                                )
                            )
                        )
                    }
                )
            }
            evalById["fuel_filter"]?.let { eval ->
                GarageComponentRow(
                    eval = eval,
                    actionLabel = "Cambiar",
                    onEdit = { editingComponentId = eval.id },
                    onAction = {
                        onStateChanged(
                            repository.saveState(
                                state.copy(
                                    fuelFilter = state.fuelFilter.copy(
                                        lastChangeKm = state.odometerKm,
                                        lastChangeEpochDay = today
                                    )
                                )
                            )
                        )
                    }
                )
            }
            evalById["chain_lube"]?.let { eval ->
                GarageComponentRow(
                    eval = eval,
                    actionLabel = "Engrasar",
                    onEdit = { editingComponentId = eval.id },
                    onAction = { onStateChanged(repository.recordChainLube(state)) }
                )
            }
            evalById["chain_kit"]?.let { eval ->
                GarageComponentRow(
                    eval = eval,
                    actionLabel = "Cambiar Kit",
                    onEdit = { editingComponentId = eval.id },
                    onAction = { showChainResetDialog = true }
                )
            }
            evalById["spark_plug"]?.let { eval ->
                GarageComponentRow(
                    eval = eval,
                    actionLabel = "Cambiar",
                    onEdit = { editingComponentId = eval.id },
                    onAction = {
                        onStateChanged(
                            repository.saveState(
                                state.copy(
                                    sparkPlug = state.sparkPlug.copy(lastChangeKm = state.odometerKm)
                                )
                            )
                        )
                    }
                )
            }
            evalById["bearings"]?.let { eval ->
                GarageComponentRow(
                    eval = eval,
                    actionLabel = "Cambiar",
                    onEdit = { editingComponentId = eval.id },
                    onAction = {
                        onStateChanged(
                            repository.saveState(
                                state.copy(
                                    bearings = state.bearings.copy(lastChangeKm = state.odometerKm)
                                )
                            )
                        )
                    }
                )
            }
        }

        // 4. Fluidos y Eléctrico
        GarageGroupCard(
            title = "🔋 Fluidos y Sistema Eléctrico",
            bannerResId = R.drawable.garage_fluidos_electrico
        ) {
            evalById["brake_fluid"]?.let { eval ->
                GarageComponentRow(
                    eval = eval,
                    actionLabel = "Purgar",
                    onEdit = { editingComponentId = eval.id },
                    onAction = {
                        onStateChanged(
                            repository.saveState(
                                state.copy(
                                    brakeFluid = state.brakeFluid.copy(lastChangeEpochDay = today)
                                )
                            )
                        )
                    }
                )
            }
            evalById["battery"]?.let { eval ->
                GarageComponentRow(
                    eval = eval,
                    actionLabel = "Nueva",
                    onEdit = { editingComponentId = eval.id },
                    onAction = {
                        onStateChanged(
                            repository.saveState(
                                state.copy(
                                    battery = state.battery.copy(installedEpochDay = today)
                                )
                            )
                        )
                    }
                )
            }
            if (state.coolingType == CoolingType.LIQUID) {
                evalById["coolant"]?.let { eval ->
                    GarageComponentRow(
                        eval = eval,
                        actionLabel = "Cambiar",
                        onEdit = { editingComponentId = eval.id },
                        onAction = {
                            onStateChanged(
                                repository.saveState(
                                    state.copy(
                                        coolant = state.coolant.copy(
                                            lastChangeKm = state.odometerKm,
                                            lastChangeEpochDay = today
                                        )
                                    )
                                )
                            )
                        }
                    )
                }
            } else {
                Text(
                    text = "Líquido Refrigerante oculto (moto configurada como Aire / Aceite en Mi Moto).",
                    color = Color(0xFF94A3B8),
                    fontSize = 11.sp
                )
            }
        }
        } // end if (showDetailedList)

        // 5. Bitácora de Averías y Gastos
        GarageGroupCard(
            title = "📒 Bitácora de Averías y Gastos",
            bannerResId = R.drawable.garage_bitacora_averias
        ) {
            val totalUsd = repository.totalExpensesUsd(state)
            val costPerKm = repository.costPerKmUsd(state)
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = String.format(
                        Locale.US,
                        "Gasto total: $%.2f · Costo/km: $%.3f",
                        totalUsd,
                        costPerKm
                    ),
                    color = Color(0xFFCBD5E1),
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Surface(
                    onClick = { showFaultDialog = true },
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(10.dp),
                    color = Color(0xFFEF4444).copy(alpha = 0.16f),
                    border = BorderStroke(1.dp, Color(0xFFEF4444).copy(alpha = 0.6f))
                ) {
                    Text(
                        text = "+ Registrar Avería",
                        color = Color(0xFFFCA5A5),
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(vertical = 10.dp, horizontal = 10.dp)
                    )
                }
                Surface(
                    onClick = { showExpenseDialog = true },
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(10.dp),
                    color = Color(0xFF34D399).copy(alpha = 0.14f),
                    border = BorderStroke(1.dp, Color(0xFF34D399).copy(alpha = 0.5f))
                ) {
                    Text(
                        text = "+ Registrar Gasto",
                        color = Color(0xFF6EE7B7),
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(vertical = 10.dp, horizontal = 10.dp)
                    )
                }
            }

            // Últimos mantenimientos y tanqueos registrados
            Text(
                text = "Últimos gastos y tanqueos (${state.expenses.size})",
                color = Color(0xFFE5B869),
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold
            )
            if (state.expenses.isEmpty()) {
                Text(
                    text = "Sin gastos ni tanqueos registrados todavía.",
                    color = Color(0xFF94A3B8),
                    fontSize = 12.sp
                )
            } else {
                state.expenses.take(8).forEach { exp ->
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(10.dp),
                        color = Color(0xFF0E1B20),
                        border = BorderStroke(1.dp, Color(0xFF21424D))
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Row(
                                modifier = Modifier.weight(1f),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp)
                            ) {
                                Text(text = expenseCategoryEmoji(exp.category), fontSize = 18.sp)
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = exp.note.ifBlank { exp.category.label },
                                        color = Color.White,
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.Bold,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                    Text(
                                        text = "${exp.category.label} · ${"%,d".format(exp.odometerKm)} km",
                                        color = Color(0xFF94A3B8),
                                        fontSize = 11.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                }
                            }
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(
                                text = String.format(Locale.US, "$%.2f", exp.amountUsd),
                                color = Color(0xFF34D399),
                                fontSize = 13.sp,
                                fontWeight = FontWeight.ExtraBold
                            )
                        }
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "Averías (${state.faults.size})",
                    color = Color(0xFF94A3B8),
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold
                )
                TextButton(onClick = { showOnlyOpenFaults = !showOnlyOpenFaults }) {
                    Text(
                        text = if (showOnlyOpenFaults) "Ver todas" else "Solo abiertas",
                        color = Color(0xFFE5B869),
                        fontSize = 11.sp
                    )
                }
            }

            val displayedFaults = if (showOnlyOpenFaults) {
                state.faults.filter { it.status != FaultStatus.RESOLVED }
            } else {
                state.faults
            }

            if (displayedFaults.isEmpty()) {
                Text(
                    text = "Sin averías registradas.",
                    color = Color(0xFF94A3B8),
                    fontSize = 12.sp
                )
            } else {
                displayedFaults.take(5).forEach { fault ->
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(10.dp),
                        color = Color(0xFF0F172A).copy(alpha = 0.72f),
                        border = BorderStroke(1.dp, Color(0xFF334155))
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(10.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = "${fault.system.label} · ${fault.severity.label} (${fault.odometerKm} km)",
                                    color = Color.White,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Bold
                                )
                                Text(
                                    text = fault.description,
                                    color = Color(0xFFCBD5E1),
                                    fontSize = 11.sp
                                )
                            }
                            Spacer(modifier = Modifier.width(8.dp))
                            val nextStatus = when (fault.status) {
                                FaultStatus.OPEN -> FaultStatus.IN_WORKSHOP
                                FaultStatus.IN_WORKSHOP -> FaultStatus.RESOLVED
                                FaultStatus.RESOLVED -> FaultStatus.OPEN
                            }
                            Surface(
                                onClick = {
                                    onStateChanged(
                                        repository.updateFaultStatus(state, fault.id, nextStatus)
                                    )
                                },
                                shape = RoundedCornerShape(8.dp),
                                color = Color(0xFF1E293B),
                                border = BorderStroke(1.dp, Color(0xFF475569))
                            ) {
                                Text(
                                    text = fault.status.label,
                                    color = if (fault.status == FaultStatus.RESOLVED) Color(0xFF34D399) else Color(0xFFF59E0B),
                                    fontSize = 10.sp,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp)
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    if (showOdometerDialog) {
        OdometerCalibrationDialog(
            currentKm = state.odometerKm,
            onDismiss = { showOdometerDialog = false },
            onConfirm = { newKm ->
                onStateChanged(repository.saveState(state.copy(odometerKm = newKm)))
                showOdometerDialog = false
            }
        )
    }

    selectedInsight?.let { insight ->
        GarageComponentDetailDialog(
            insight = insight,
            onDismiss = { selectedInsightId = null },
            onRegisterMaintenance = {
                applyQuickMaintenance(insight.id)
                selectedInsightId = null
            },
            onEditParameters = {
                selectedInsightId = null
                editingComponentId = insight.id
            }
        )
    }

    if (showFuelDialog) {
        QuickFuelDialog(
            odometerKm = state.odometerKm,
            onDismiss = { showFuelDialog = false },
            onSave = { liters, amountUsd, isFullTank, note ->
                onStateChanged(
                    repository.recordRefuel(
                        state = state,
                        liters = liters,
                        amountUsd = amountUsd,
                        isFullTank = isFullTank,
                        note = note
                    )
                )
                Toast.makeText(
                    context,
                    if (isFullTank) "Tanqueo lleno registrado (100%)" else "Carga parcial registrada",
                    Toast.LENGTH_SHORT
                ).show()
                showFuelDialog = false
            }
        )
    }

    if (showFuelConfigDialog) {
        FuelTankConfigDialog(
            spec = state.fuelTank,
            onDismiss = { showFuelConfigDialog = false },
            onConfirm = { capacityLiters, kmPerLiter, reservePct ->
                onStateChanged(
                    repository.updateFuelTankConfig(
                        state = state,
                        tankCapacityLiters = capacityLiters,
                        configuredKmPerLiter = kmPerLiter,
                        reserveThresholdPct = reservePct
                    )
                )
                Toast.makeText(context, "Configuración de tanque guardada", Toast.LENGTH_SHORT).show()
                showFuelConfigDialog = false
            }
        )
    }

    if (showChainResetDialog) {
        ChainKitResetDialog(
            onDismiss = { showChainResetDialog = false },
            onConfirm = { resetToZero ->
                onStateChanged(repository.recordChainKitReplacement(state, resetToZero))
                showChainResetDialog = false
            }
        )
    }

    editingComponentId?.let { componentId ->
        GarageComponentEditDialog(
            componentId = componentId,
            state = state,
            onDismiss = { editingComponentId = null },
            onSave = { updated ->
                onStateChanged(repository.saveState(updated))
                editingComponentId = null
            }
        )
    }

    if (showFaultDialog) {
        AddFaultDialog(
            onDismiss = { showFaultDialog = false },
            onConfirm = { system, severity, desc ->
                onStateChanged(repository.addFault(state, system, severity, desc))
                showFaultDialog = false
            }
        )
    }

    if (showExpenseDialog) {
        AddExpenseDialog(
            onDismiss = { showExpenseDialog = false },
            onConfirm = { category, amount, note ->
                onStateChanged(repository.addExpense(state, category, amount, note))
                showExpenseDialog = false
            }
        )
    }
}

@Composable
private fun SemaphorePill(text: String, color: Color, modifier: Modifier = Modifier) {
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(8.dp),
        color = color.copy(alpha = 0.14f),
        border = BorderStroke(1.dp, color.copy(alpha = 0.45f))
    ) {
        Text(
            text = text,
            color = color,
            fontSize = 11.sp,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp)
        )
    }
}

@Composable
private fun GarageGroupCard(
    title: String,
    @DrawableRes bannerResId: Int? = null,
    content: @Composable () -> Unit
) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(
                Brush.verticalGradient(
                    listOf(
                        Color(0xFF1A2130).copy(alpha = 0.86f),
                        Color(0xFF121620).copy(alpha = 0.88f)
                    )
                )
            )
            .border(1.dp, Color(0xFF334155), RoundedCornerShape(16.dp))
    ) {
        Column {
            if (bannerResId != null) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(94.dp)
                ) {
                    Image(
                        painter = painterResource(id = bannerResId),
                        contentDescription = title,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize()
                    )
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(
                                Brush.verticalGradient(
                                    listOf(
                                        Color(0x220B0F17),
                                        Color(0xE6121620)
                                    )
                                )
                            )
                    )
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .align(Alignment.BottomCenter)
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row(
                            modifier = Modifier.weight(1f),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Box(
                                modifier = Modifier
                                    .width(3.dp)
                                    .height(16.dp)
                                    .clip(RoundedCornerShape(2.dp))
                                    .background(Color(0xFFE5B869))
                            )
                            Text(
                                text = title,
                                color = Color(0xFFE5B869),
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(
                            text = "Toca para editar",
                            color = Color(0xFFCBD5E1),
                            fontSize = 10.sp,
                            maxLines = 1,
                            softWrap = false
                        )
                    }
                }
            }
            Column(
                modifier = Modifier.padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                if (bannerResId == null) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Box(
                                modifier = Modifier
                                    .width(3.dp)
                                    .height(16.dp)
                                    .clip(RoundedCornerShape(2.dp))
                                    .background(Color(0xFFE5B869))
                            )
                            Text(
                                text = title,
                                color = Color(0xFFE5B869),
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Bold
                            )
                        }
                        Text(
                            text = "Toca para editar",
                            color = Color(0xFF94A3B8),
                            fontSize = 10.sp
                        )
                    }
                }
                content()
            }
        }
    }
}

@Composable
private fun GarageComponentRow(
    eval: ComponentEvaluation,
    actionLabel: String,
    onEdit: () -> Unit = {},
    onAction: () -> Unit
) {
    val badgeColor = when (eval.status) {
        GarageStatus.OK -> Color(0xFF34D399)
        GarageStatus.WARNING -> Color(0xFFF59E0B)
        GarageStatus.CRITICAL -> Color(0xFFEF4444)
    }
    val statusFill = when (eval.status) {
        GarageStatus.OK -> 1f
        GarageStatus.WARNING -> 0.45f
        GarageStatus.CRITICAL -> 0.15f
    }
    Surface(
        onClick = onEdit,
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        color = Color(0xFF0E1420).copy(alpha = 0.82f),
        border = BorderStroke(1.dp, badgeColor.copy(alpha = 0.42f))
    ) {
        Column {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 11.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    modifier = Modifier.weight(1f),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(9.dp)
                ) {
                    Box(
                        modifier = Modifier
                            .size(10.dp)
                            .clip(CircleShape)
                            .background(badgeColor)
                    )
                    Column {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Text(
                                text = eval.title,
                                color = Color.White,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false)
                            )
                            Text(
                                text = "• ${eval.status.label}",
                                color = badgeColor,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                softWrap = false
                            )
                        }
                        Spacer(modifier = Modifier.height(2.dp))
                        Text(
                            text = eval.summary,
                            color = Color(0xFFCBD5E1),
                            fontSize = 11.sp
                        )
                    }
                }
                Spacer(modifier = Modifier.width(8.dp))
                Surface(
                    onClick = onAction,
                    shape = RoundedCornerShape(8.dp),
                    color = Color(0xFF1F2937).copy(alpha = 0.92f),
                    border = BorderStroke(1.dp, Color(0xFFE5B869).copy(alpha = 0.55f))
                ) {
                    Text(
                        text = actionLabel,
                        color = Color(0xFFE5B869),
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)
                    )
                }
            }
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(2.5.dp)
                    .background(Color(0xFF1E293B))
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth(statusFill)
                        .height(2.5.dp)
                        .background(badgeColor.copy(alpha = 0.85f))
                )
            }
        }
    }
}
