package com.rutabikersync.app.feature.profile

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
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
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.rutabikersync.app.feature.profile.garage.ExpenseCategory
import com.rutabikersync.app.feature.profile.garage.FuelEvaluation
import com.rutabikersync.app.feature.profile.garage.FuelLevelState
import com.rutabikersync.app.feature.profile.garage.FuelTankSpec
import com.rutabikersync.app.feature.profile.garage.GarageComponentInsight
import com.rutabikersync.app.feature.profile.garage.GarageStatus
import java.util.Locale

private val MotoTealSurface = Color(0xFF0E1B20)
private val MotoTealCard = Color(0xFF13252C)
private val MotoTealBorder = Color(0xFF21424D)
private val MotoAccentCyan = Color(0xFF2DD4BF)
private val MotoGold = Color(0xFFE5B869)
private val MotoEmerald = Color(0xFF10B981)
private val MotoAmber = Color(0xFFF59E0B)
private val MotoCrimson = Color(0xFFEF4444)

private fun statusColorFor(lifePct: Int, status: GarageStatus): Color = when {
    status == GarageStatus.CRITICAL || lifePct < 20 -> MotoCrimson
    status == GarageStatus.WARNING || lifePct < 50 -> MotoAmber
    else -> MotoEmerald
}

/**
 * Anillo circular de vida útil restante (%) dibujado en Canvas nativo.
 */
@Composable
fun GarageLifeRing(
    lifePct: Int,
    status: GarageStatus,
    size: Dp = 54.dp,
    strokeWidth: Dp = 5.dp,
    modifier: Modifier = Modifier
) {
    val ringColor = statusColorFor(lifePct, status)
    val clamped = lifePct.coerceIn(0, 100)
    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier.size(size)
    ) {
        Canvas(modifier = Modifier.size(size)) {
            val strokePx = strokeWidth.toPx()
            val inset = strokePx / 2f
            val arcSize = Size(this.size.width - strokePx, this.size.height - strokePx)
            val topLeft = Offset(inset, inset)

            // Pista base
            drawArc(
                color = Color(0xFF1E323A),
                startAngle = -90f,
                sweepAngle = 360f,
                useCenter = false,
                topLeft = topLeft,
                size = arcSize,
                style = Stroke(width = strokePx, cap = StrokeCap.Round)
            )
            // Arco activo de vida útil
            val sweep = if (clamped == 0) 360f else (clamped / 100f) * 360f
            drawArc(
                color = if (clamped == 0) MotoCrimson.copy(alpha = 0.85f) else ringColor,
                startAngle = -90f,
                sweepAngle = sweep,
                useCenter = false,
                topLeft = topLeft,
                size = arcSize,
                style = Stroke(width = strokePx, cap = StrokeCap.Round)
            )
        }
        Text(
            text = "$clamped%",
            color = Color.White,
            fontSize = if (size >= 64.dp) 15.sp else 12.sp,
            fontWeight = FontWeight.ExtraBold
        )
    }
}

/**
 * Dashboard de Indicadores (rejilla de 3 columnas con anillos de vida útil %).
 */
@Composable
fun GarageIndicatorsDashboard(
    insights: List<GarageComponentInsight>,
    showAll: Boolean,
    onToggleShowAll: () -> Unit,
    onSelectComponent: (GarageComponentInsight) -> Unit
) {
    val displayed = if (showAll) insights else insights.take(6)

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(18.dp))
            .background(MotoTealSurface)
            .border(1.dp, MotoTealBorder, RoundedCornerShape(18.dp))
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column {
                Text(
                    text = "INDICADORES DE VIDA ÚTIL",
                    color = MotoAccentCyan,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.ExtraBold,
                    letterSpacing = 0.9.sp
                )
                Text(
                    text = "Toca un componente para ver su ficha",
                    color = Color(0xFF94A3B8),
                    fontSize = 11.sp
                )
            }
            if (insights.size > 6) {
                Surface(
                    onClick = onToggleShowAll,
                    shape = RoundedCornerShape(16.dp),
                    color = MotoTealCard,
                    border = BorderStroke(1.dp, MotoAccentCyan.copy(alpha = 0.45f))
                ) {
                    Text(
                        text = if (showAll) "Ver menos" else "Ver todos (${insights.size})",
                        color = MotoAccentCyan,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp)
                    )
                }
            }
        }

        // Rejilla fija de 3 columnas (sin LazyGrid dentro de Column scrolleable)
        val rows = displayed.chunked(3)
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            rows.forEach { rowItems ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    rowItems.forEach { insight ->
                        val accent = statusColorFor(insight.lifeRemainingPct, insight.status)
                        Column(
                            modifier = Modifier
                                .weight(1f)
                                .clip(RoundedCornerShape(14.dp))
                                .background(MotoTealCard)
                                .border(1.dp, accent.copy(alpha = 0.35f), RoundedCornerShape(14.dp))
                                .clickable { onSelectComponent(insight) }
                                .padding(horizontal = 6.dp, vertical = 10.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Text(
                                text = insight.shortTitle,
                                color = Color.White,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                                textAlign = TextAlign.Center,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            GarageLifeRing(
                                lifePct = insight.lifeRemainingPct,
                                status = insight.status,
                                size = 50.dp,
                                strokeWidth = 4.5.dp
                            )
                            Text(
                                text = insight.remainingLabel,
                                color = accent,
                                fontSize = 9.5.sp,
                                fontWeight = FontWeight.SemiBold,
                                textAlign = TextAlign.Center,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                    repeat(3 - rowItems.size) {
                        Spacer(modifier = Modifier.weight(1f))
                    }
                }
            }
        }
    }
}

/**
 * Línea de tiempo de Próximos Mantenimientos por prioridad (estilo Moto-Maintain).
 */
@Composable
fun GarageServiceTimeline(
    prioritizedInsights: List<GarageComponentInsight>,
    showAll: Boolean,
    onToggleShowAll: () -> Unit,
    onSelectComponent: (GarageComponentInsight) -> Unit
) {
    val displayed = if (showAll) prioritizedInsights else prioritizedInsights.take(4)

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(18.dp))
            .background(MotoTealSurface)
            .border(1.dp, MotoTealBorder, RoundedCornerShape(18.dp))
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column {
                Text(
                    text = "PRÓXIMOS MANTENIMIENTOS",
                    color = MotoGold,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.ExtraBold,
                    letterSpacing = 0.9.sp
                )
                Text(
                    text = "Ordenados por prioridad y desgaste",
                    color = Color(0xFF94A3B8),
                    fontSize = 11.sp
                )
            }
            if (prioritizedInsights.size > 4) {
                Text(
                    text = if (showAll) "Ver menos" else "Ver todos",
                    color = MotoAccentCyan,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier
                        .clickable { onToggleShowAll() }
                        .padding(horizontal = 6.dp, vertical = 4.dp)
                )
            }
        }

        displayed.forEach { insight ->
            val accent = statusColorFor(insight.lifeRemainingPct, insight.status)
            val cardTint = when {
                insight.status == GarageStatus.CRITICAL || insight.lifeRemainingPct < 20 ->
                    Color(0xFF2B1419)
                insight.status == GarageStatus.WARNING || insight.lifeRemainingPct < 50 ->
                    Color(0xFF272112)
                else ->
                    Color(0xFF102521)
            }
            val badgeText = when {
                insight.status == GarageStatus.CRITICAL || insight.lifeRemainingPct < 20 -> "ATENDER"
                insight.status == GarageStatus.WARNING || insight.lifeRemainingPct < 50 -> "PRÓXIMO"
                else -> "ÓPTIMO"
            }

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onSelectComponent(insight) },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                // Punto de línea de tiempo
                Box(
                    modifier = Modifier
                        .size(12.dp)
                        .clip(CircleShape)
                        .background(accent)
                        .border(2.dp, accent.copy(alpha = 0.35f), CircleShape)
                )

                // Tarjeta de servicio estilo Moto-Maintain
                Row(
                    modifier = Modifier
                        .weight(1f)
                        .clip(RoundedCornerShape(14.dp))
                        .background(cardTint)
                        .border(1.dp, accent.copy(alpha = 0.45f), RoundedCornerShape(14.dp))
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    GarageLifeRing(
                        lifePct = insight.lifeRemainingPct,
                        status = insight.status,
                        size = 44.dp,
                        strokeWidth = 4.dp
                    )
                    Column(
                        modifier = Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(2.dp)
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Text(
                                text = insight.title,
                                color = Color.White,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false)
                            )
                            Text(
                                text = badgeText,
                                color = accent,
                                fontSize = 9.5.sp,
                                fontWeight = FontWeight.ExtraBold
                            )
                        }
                        val nextLabel = insight.nextServiceKm?.let { "Próximo: ${"%,d".format(it)} km · " }.orEmpty()
                        Text(
                            text = "$nextLabel${insight.remainingLabel}",
                            color = accent,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Text(
                            text = insight.technicalDescription,
                            color = Color(0xFFCBD5E1),
                            fontSize = 10.5.sp,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    Text(
                        text = "›",
                        color = accent,
                        fontSize = 20.sp,
                        fontWeight = FontWeight.Bold
                    )
                }
            }
        }
    }
}

/**
 * Herramientas rápidas (Tanqueo, Gasto/Servicio, Avería, Lista Detallada).
 */
@Composable
fun GarageQuickToolsGrid(
    showDetailedList: Boolean,
    onAddFuel: () -> Unit,
    onAddExpense: () -> Unit,
    onAddFault: () -> Unit,
    onToggleDetailedList: () -> Unit
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            QuickToolTile(
                emoji = "⛽",
                title = "Registrar Tanqueo",
                subtitle = "Combustible y km",
                accent = MotoGold,
                backgroundBrush = Brush.linearGradient(listOf(Color(0xFF2B2111), Color(0xFF171C24))),
                onClick = onAddFuel,
                modifier = Modifier.weight(1f)
            )
            QuickToolTile(
                emoji = "🔧",
                title = "Registrar Gasto",
                subtitle = "Servicio o repuesto",
                accent = MotoAccentCyan,
                backgroundBrush = Brush.linearGradient(listOf(Color(0xFF102A30), Color(0xFF141B24))),
                onClick = onAddExpense,
                modifier = Modifier.weight(1f)
            )
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            QuickToolTile(
                emoji = "🚨",
                title = "Reportar Avería",
                subtitle = "Bitácora de taller",
                accent = MotoCrimson,
                backgroundBrush = Brush.linearGradient(listOf(Color(0xFF2B1419), Color(0xFF161A22))),
                onClick = onAddFault,
                modifier = Modifier.weight(1f)
            )
            QuickToolTile(
                emoji = "⚙️",
                title = if (showDetailedList) "Ocultar Lista" else "Parametrizar",
                subtitle = if (showDetailedList) "Vista compacta" else "Editar intervalos",
                accent = MotoEmerald,
                backgroundBrush = Brush.linearGradient(listOf(Color(0xFF112920), Color(0xFF141B22))),
                onClick = onToggleDetailedList,
                modifier = Modifier.weight(1f)
            )
        }
    }
}

@Composable
private fun QuickToolTile(
    emoji: String,
    title: String,
    subtitle: String,
    accent: Color,
    backgroundBrush: Brush,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(14.dp))
            .background(backgroundBrush)
            .border(1.dp, accent.copy(alpha = 0.45f), RoundedCornerShape(14.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Text(text = emoji, fontSize = 20.sp)
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                color = Color.White,
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Text(
                text = subtitle,
                color = Color(0xFF94A3B8),
                fontSize = 10.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

/**
 * Ficha individual de componente: alerta roja si está vencido, estado actual vs.
 * parametrización, próximo mantenimiento, probabilidad de cambio y acciones directas.
 */
@Composable
fun GarageComponentDetailDialog(
    insight: GarageComponentInsight,
    onDismiss: () -> Unit,
    onRegisterMaintenance: () -> Unit,
    onEditParameters: () -> Unit
) {
    val accent = statusColorFor(insight.lifeRemainingPct, insight.status)
    val needsAttention = insight.status == GarageStatus.CRITICAL || insight.lifeRemainingPct < 20

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = MotoTealSurface,
        title = {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                GarageLifeRing(
                    lifePct = insight.lifeRemainingPct,
                    status = insight.status,
                    size = 56.dp,
                    strokeWidth = 5.dp
                )
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = insight.title,
                        color = Color.White,
                        fontSize = 17.sp,
                        fontWeight = FontWeight.ExtraBold
                    )
                    Text(
                        text = insight.summary,
                        color = accent,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                }
            }
        },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                if (needsAttention) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(MotoCrimson.copy(alpha = 0.22f))
                            .border(1.dp, MotoCrimson.copy(alpha = 0.7f), RoundedCornerShape(10.dp))
                            .padding(10.dp)
                    ) {
                        val lastTxt = insight.lastServiceKm?.let { " Último registro: ${"%,d".format(it)} km." }.orEmpty()
                        Text(
                            text = "⚠ Según tu odómetro actual (${"%,d".format(insight.currentOdometerKm)} km), conviene atender este mantenimiento cuanto antes.$lastTxt",
                            color = Color(0xFFFECACA),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold
                        )
                    }
                }

                // Estado actual
                DetailSectionHeader("Estado actual de tu moto")
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    DetailMetricColumn(
                        label = "Kilometraje actual",
                        value = "${"%,d".format(insight.currentOdometerKm)} km",
                        valueColor = Color.White
                    )
                    DetailMetricColumn(
                        label = "Parametrización",
                        value = insight.intervalLabel,
                        valueColor = MotoAccentCyan,
                        alignEnd = true
                    )
                }

                // Próximo mantenimiento
                DetailSectionHeader("Próximo mantenimiento")
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    DetailMetricColumn(
                        label = "Próximo objetivo",
                        value = insight.nextServiceKm?.let { "${"%,d".format(it)} km" } ?: insight.remainingLabel,
                        valueColor = MotoGold
                    )
                    DetailMetricColumn(
                        label = "Probabilidad de cambio",
                        value = "${insight.changeProbabilityPct}%",
                        valueColor = accent,
                        alignEnd = true
                    )
                }

                // Descripción técnica
                DetailSectionHeader("Por qué importa")
                Text(
                    text = insight.technicalDescription,
                    color = Color(0xFFCBD5E1),
                    fontSize = 12.sp,
                    lineHeight = 17.sp
                )
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    onRegisterMaintenance()
                    onDismiss()
                },
                colors = ButtonDefaults.buttonColors(
                    containerColor = MotoGold,
                    contentColor = Color(0xFF0E131B)
                )
            ) {
                Text("Registrar cambio", fontWeight = FontWeight.Bold)
            }
        },
        dismissButton = {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                OutlinedButton(
                    onClick = {
                        onDismiss()
                        onEditParameters()
                    },
                    border = BorderStroke(1.dp, MotoAccentCyan.copy(alpha = 0.6f))
                ) {
                    Text("Parametrizar", color = MotoAccentCyan, fontSize = 12.sp)
                }
                TextButton(onClick = onDismiss) {
                    Text("Cerrar", color = Color(0xFF94A3B8))
                }
            }
        }
    )
}

@Composable
private fun DetailSectionHeader(title: String) {
    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(
            text = title,
            color = Color.White,
            fontSize = 12.sp,
            fontWeight = FontWeight.Bold
        )
        Box(
            modifier = Modifier
                .width(42.dp)
                .height(2.5.dp)
                .clip(RoundedCornerShape(2.dp))
                .background(MotoGold)
        )
    }
}

@Composable
private fun DetailMetricColumn(
    label: String,
    value: String,
    valueColor: Color,
    alignEnd: Boolean = false
) {
    Column(horizontalAlignment = if (alignEnd) Alignment.End else Alignment.Start) {
        Text(text = label, color = Color(0xFF94A3B8), fontSize = 11.sp)
        Text(
            text = value,
            color = valueColor,
            fontSize = 16.sp,
            fontWeight = FontWeight.ExtraBold
        )
    }
}

/**
 * Tarjeta de nivel de combustible estimado, autonomia en rango y aviso de reserva.
 */
@Composable
fun GarageFuelLevelCard(
    spec: FuelTankSpec,
    evaluation: FuelEvaluation,
    onRefuelClick: () -> Unit,
    onConfigClick: () -> Unit
) {
    val accentColor = when (evaluation.levelState) {
        FuelLevelState.RESERVE -> MotoCrimson
        FuelLevelState.LOW -> MotoAmber
        FuelLevelState.OK -> MotoEmerald
        FuelLevelState.NO_DATA,
        FuelLevelState.PARTIAL_UNKNOWN,
        FuelLevelState.NEEDS_RECALIBRATION -> MotoAccentCyan
    }

    val borderColor = when (evaluation.levelState) {
        FuelLevelState.RESERVE -> MotoCrimson.copy(alpha = 0.75f)
        FuelLevelState.LOW -> MotoAmber.copy(alpha = 0.65f)
        else -> MotoTealBorder
    }

    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        color = MotoTealSurface,
        border = BorderStroke(1.dp, borderColor)
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "COMBUSTIBLE ESTIMADO",
                        color = MotoGold,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.ExtraBold,
                        letterSpacing = 1.sp
                    )
                    Text(
                        text = String.format(
                            Locale.US,
                            "Tanque %.1f L · Reserva %d%%",
                            spec.tankCapacityLiters,
                            spec.reserveThresholdPct
                        ),
                        color = Color(0xFF94A3B8),
                        fontSize = 11.sp
                    )
                }
                OutlinedButton(
                    onClick = onConfigClick,
                    border = BorderStroke(1.dp, MotoTealBorder),
                    shape = RoundedCornerShape(10.dp)
                ) {
                    Text("Configurar", color = MotoAccentCyan, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                }
            }

            when (evaluation.levelState) {
                FuelLevelState.NO_DATA -> {
                    Text(
                        text = "Registra tu primer tanqueo lleno para estimar el nivel de combustible.",
                        color = Color(0xFFCBD5E1),
                        fontSize = 12.sp
                    )
                }

                FuelLevelState.NEEDS_RECALIBRATION -> {
                    Text(
                        text = "Odómetro ajustado — registra un tanqueo lleno para recalibrar el nivel.",
                        color = MotoAmber,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                }

                FuelLevelState.PARTIAL_UNKNOWN -> {
                    val partialL = evaluation.lastPartialLiters?.let {
                        String.format(Locale.US, "%.1f L", it)
                    } ?: "carga parcial"
                    val kmSince = evaluation.kmSinceLastRefuel ?: 0
                    Text(
                        text = "Nivel desconocido (última carga parcial)",
                        color = Color.White,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold
                    )
                    Text(
                        text = "Cargaste $partialL · +${"%,d".format(kmSince)} km desde entonces. Llena el tanque para recalibrar el nivel.",
                        color = Color(0xFFCBD5E1),
                        fontSize = 12.sp
                    )
                }

                FuelLevelState.OK, FuelLevelState.LOW, FuelLevelState.RESERVE -> {
                    val pct = evaluation.remainingPct ?: 0
                    val remLiters = evaluation.remainingLiters ?: 0.0
                    val minKm = evaluation.rangeMinKm ?: 0
                    val maxKm = evaluation.rangeMaxKm ?: 0

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.Bottom
                    ) {
                        Row(
                            verticalAlignment = Alignment.Bottom,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Text(
                                text = "$pct%",
                                color = accentColor,
                                fontSize = 26.sp,
                                fontWeight = FontWeight.ExtraBold
                            )
                            Text(
                                text = String.format(
                                    Locale.US,
                                    "%.1f L / %.1f L",
                                    remLiters,
                                    spec.tankCapacityLiters
                                ),
                                color = Color(0xFFCBD5E1),
                                fontSize = 13.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.padding(bottom = 3.dp)
                            )
                        }
                        Text(
                            text = if (maxKm <= 0) {
                                "~0 km (estimado)"
                            } else {
                                "~$minKm–$maxKm km (estimado)"
                            },
                            color = Color.White,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold
                        )
                    }

                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(10.dp)
                            .clip(RoundedCornerShape(6.dp))
                            .background(Color(0xFF0B1317))
                    ) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth((pct / 100f).coerceIn(0f, 1f))
                                .height(10.dp)
                                .clip(RoundedCornerShape(6.dp))
                                .background(accentColor)
                        )
                    }

                    val consumptionText = if (evaluation.isMeasuredConsumption) {
                        String.format(Locale.US, "Rendimiento real: %.1f km/L", evaluation.effectiveKmPerLiter)
                    } else {
                        String.format(
                            Locale.US,
                            "Rendimiento estimado: %.1f km/L (ajusta en Configurar)",
                            evaluation.effectiveKmPerLiter
                        )
                    }
                    Text(
                        text = consumptionText,
                        color = Color(0xFF94A3B8),
                        fontSize = 11.sp
                    )

                    evaluation.alertMessage?.let { alert ->
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .background(accentColor.copy(alpha = 0.18f))
                                .border(1.dp, accentColor.copy(alpha = 0.7f), RoundedCornerShape(10.dp))
                                .padding(10.dp)
                        ) {
                            Text(
                                text = "⚠ $alert",
                                color = if (evaluation.levelState == FuelLevelState.RESERVE) {
                                    Color(0xFFFECACA)
                                } else {
                                    Color(0xFFFDE68A)
                                },
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold
                            )
                        }
                    }

                    Text(
                        text = "Cálculo estimado según odómetro y rendimiento; verifica siempre el tablero físico.",
                        color = Color(0xFF64748B),
                        fontSize = 10.sp
                    )
                }
            }

            Button(
                onClick = onRefuelClick,
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(10.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = if (evaluation.levelState == FuelLevelState.RESERVE) MotoCrimson else MotoGold,
                    contentColor = if (evaluation.levelState == FuelLevelState.RESERVE) Color.White else Color(0xFF0E131B)
                )
            ) {
                Text("⛽ Registrar Tanqueo", fontWeight = FontWeight.Bold)
            }
        }
    }
}

/**
 * Diálogo rápido de Tanqueo de combustible (actualiza nivel estimado y registra gasto FUEL).
 */
@Composable
fun QuickFuelDialog(
    odometerKm: Int,
    onDismiss: () -> Unit,
    onSave: (liters: Double, amountUsd: Double, isFullTank: Boolean, note: String) -> Unit
) {
    var isFullTank by remember { mutableStateOf(true) }
    var litersText by remember { mutableStateOf("") }
    var amountText by remember { mutableStateOf("") }
    var stationNote by remember { mutableStateOf("") }

    val fieldColors = OutlinedTextFieldDefaults.colors(
        focusedTextColor = Color.White,
        unfocusedTextColor = Color.White,
        focusedBorderColor = MotoGold,
        unfocusedBorderColor = MotoTealBorder
    )

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = MotoTealSurface,
        title = {
            Text("⛽ Registrar Tanqueo", color = MotoGold, fontWeight = FontWeight.Bold)
        },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    text = "Odómetro actual: ${"%,d".format(odometerKm)} km",
                    color = Color(0xFF94A3B8),
                    fontSize = 12.sp
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Surface(
                        onClick = { isFullTank = true },
                        modifier = Modifier.weight(1f),
                        shape = RoundedCornerShape(10.dp),
                        color = if (isFullTank) MotoEmerald.copy(alpha = 0.2f) else MotoTealCard,
                        border = BorderStroke(1.dp, if (isFullTank) MotoEmerald else MotoTealBorder)
                    ) {
                        Text(
                            text = "Tanque lleno",
                            color = if (isFullTank) MotoEmerald else Color(0xFFCBD5E1),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.padding(vertical = 8.dp)
                        )
                    }
                    Surface(
                        onClick = { isFullTank = false },
                        modifier = Modifier.weight(1f),
                        shape = RoundedCornerShape(10.dp),
                        color = if (!isFullTank) MotoAmber.copy(alpha = 0.2f) else MotoTealCard,
                        border = BorderStroke(1.dp, if (!isFullTank) MotoAmber else MotoTealBorder)
                    ) {
                        Text(
                            text = "Carga parcial",
                            color = if (!isFullTank) MotoAmber else Color(0xFFCBD5E1),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.padding(vertical = 8.dp)
                        )
                    }
                }
                Text(
                    text = if (isFullTank) {
                        "Ancla el nivel al 100% de la capacidad de tu tanque y calibra el rendimiento real."
                    } else {
                        "Registra los litros cargados; el nivel absoluto quedará desconocido hasta el próximo lleno."
                    },
                    color = Color(0xFF94A3B8),
                    fontSize = 11.sp
                )
                OutlinedTextField(
                    value = litersText,
                    onValueChange = { litersText = it.filter { ch -> ch.isDigit() || ch == '.' || ch == ',' } },
                    label = { Text("Litros cargados (L)", color = Color(0xFF94A3B8)) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    singleLine = true,
                    colors = fieldColors,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = amountText,
                    onValueChange = { amountText = it.filter { ch -> ch.isDigit() || ch == '.' || ch == ',' } },
                    label = { Text("Monto pagado (USD)", color = Color(0xFF94A3B8)) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    singleLine = true,
                    colors = fieldColors,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = stationNote,
                    onValueChange = { stationNote = it },
                    label = { Text("Estación / Nota (opcional)", color = Color(0xFF94A3B8)) },
                    singleLine = true,
                    colors = fieldColors,
                    modifier = Modifier.fillMaxWidth()
                )
            }
        },
        confirmButton = {
            val parsedLiters = litersText.replace(',', '.').toDoubleOrNull() ?: 0.0
            val parsedAmount = amountText.replace(',', '.').toDoubleOrNull() ?: 0.0
            val canSave = if (isFullTank) {
                parsedLiters > 0.0 || parsedAmount > 0.0
            } else {
                parsedLiters > 0.0
            }
            Button(
                enabled = canSave,
                onClick = {
                    if (canSave) {
                        onSave(parsedLiters, parsedAmount, isFullTank, stationNote.trim())
                        onDismiss()
                    }
                },
                colors = ButtonDefaults.buttonColors(containerColor = MotoGold, contentColor = Color(0xFF0E131B))
            ) {
                Text("Guardar tanqueo", fontWeight = FontWeight.Bold)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("Cancelar", color = Color(0xFF94A3B8))
            }
        }
    )
}

fun expenseCategoryEmoji(category: ExpenseCategory): String = when (category) {
    ExpenseCategory.FUEL -> "⛽"
    ExpenseCategory.MAINTENANCE -> "🔧"
    ExpenseCategory.PARTS -> "⚙️"
    ExpenseCategory.TIRES -> "🛞"
    ExpenseCategory.REPAIR -> "🚨"
    ExpenseCategory.OTHER -> "🧾"
}
