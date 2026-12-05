package com.rutabikersync.app.feature.livemap

import android.graphics.Paint
import android.graphics.Typeface
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Cálculos puros del velocímetro analógico transparente HUD (0–220 km/h).
 */
internal object SpeedometerMath {
    const val MIN_SPEED_KMH: Float = 0f
    const val MAX_SPEED_KMH: Float = 220f
    const val START_ANGLE_DEGREES: Float = 150f
    const val SWEEP_ANGLE_DEGREES: Float = 240f
    const val MAJOR_STEP_KMH: Int = 20
    const val MINOR_STEP_KMH: Int = 10

    fun clampSpeed(speedKmh: Float): Float {
        if (!speedKmh.isFinite()) return MIN_SPEED_KMH
        return speedKmh.coerceIn(MIN_SPEED_KMH, MAX_SPEED_KMH)
    }

    fun speedToProgress(speedKmh: Float): Float =
        (clampSpeed(speedKmh) - MIN_SPEED_KMH) / (MAX_SPEED_KMH - MIN_SPEED_KMH)

    fun speedToNeedleAngleDegrees(speedKmh: Float): Float =
        START_ANGLE_DEGREES + (speedToProgress(speedKmh) * SWEEP_ANGLE_DEGREES)

    fun majorTicks(): List<Int> =
        (0..MAX_SPEED_KMH.toInt() step MAJOR_STEP_KMH).toList()
}

private val NeonCrimsonGlow = Color(0xFFFF2D55)
private val NeonCrimsonSoft = Color(0x55FF2D55)
private val NeonNeedleCore = Color(0xFFFFD6E0)
private val TickWhite = Color(0xFFF8FAFC)
private val TickMuted = Color(0xCCCBD5E1)
private val HubDark = Color(0xCC0B0E14)

/**
 * Velocímetro analógico HUD transparente que se despliega debajo de la píldora de velocidad.
 * No dibuja fondo opaco para mantener visible el mapa en vivo debajo.
 */
@Composable
fun TransparentSpeedometerHud(
    visible: Boolean,
    speedKmh: Int,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier
) {
    AnimatedVisibility(
        visible = visible,
        enter = slideInVertically(
            initialOffsetY = { fullHeight -> -(fullHeight / 2) },
            animationSpec = tween(durationMillis = 220, easing = FastOutSlowInEasing)
        ) + fadeIn(animationSpec = tween(durationMillis = 180)),
        exit = slideOutVertically(
            targetOffsetY = { fullHeight -> -(fullHeight / 2) },
            animationSpec = tween(durationMillis = 200, easing = FastOutSlowInEasing)
        ) + fadeOut(animationSpec = tween(durationMillis = 160)),
        modifier = modifier
    ) {
        val animatedSpeed by animateFloatAsState(
            targetValue = SpeedometerMath.clampSpeed(speedKmh.toFloat()),
            animationSpec = tween(durationMillis = 260, easing = FastOutSlowInEasing),
            label = "transparent_speedometer_needle"
        )
        val interactionSource = remember { MutableInteractionSource() }
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .size(width = 212.dp, height = 178.dp)
                .semantics {
                    contentDescription = "Velocímetro transparente $speedKmh km/h, toca para ocultar"
                }
                .clickable(
                    interactionSource = interactionSource,
                    indication = null,
                    onClick = onDismiss
                )
        ) {
            val numberPaint = remember {
                Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    color = android.graphics.Color.WHITE
                    textAlign = Paint.Align.CENTER
                    typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
                    setShadowLayer(6f, 0f, 0f, android.graphics.Color.argb(230, 8, 10, 16))
                }
            }
            val unitPaint = remember {
                Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    color = android.graphics.Color.argb(225, 226, 232, 240)
                    textAlign = Paint.Align.CENTER
                    typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
                    setShadowLayer(5f, 0f, 0f, android.graphics.Color.argb(230, 8, 10, 16))
                }
            }
            val digitalPaint = remember {
                Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    color = android.graphics.Color.WHITE
                    textAlign = Paint.Align.CENTER
                    typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
                    setShadowLayer(8f, 0f, 0f, android.graphics.Color.argb(240, 255, 45, 85))
                }
            }

            Canvas(modifier = Modifier.size(width = 212.dp, height = 178.dp)) {
                val radius = (size.minDimension * 0.46f)
                val center = Offset(x = size.width / 2f, y = size.height * 0.56f)
                val arcTopLeft = Offset(center.x - radius, center.y - radius)
                val arcSize = Size(radius * 2f, radius * 2f)

                // 1. Arco exterior neón translúcido (sin fondo opaco)
                drawArc(
                    color = NeonCrimsonSoft,
                    startAngle = SpeedometerMath.START_ANGLE_DEGREES,
                    sweepAngle = SpeedometerMath.SWEEP_ANGLE_DEGREES,
                    useCenter = false,
                    topLeft = arcTopLeft,
                    size = arcSize,
                    style = Stroke(width = 9.dp.toPx(), cap = StrokeCap.Round)
                )
                drawArc(
                    color = NeonCrimsonGlow.copy(alpha = 0.85f),
                    startAngle = SpeedometerMath.START_ANGLE_DEGREES,
                    sweepAngle = SpeedometerMath.SWEEP_ANGLE_DEGREES,
                    useCenter = false,
                    topLeft = arcTopLeft,
                    size = arcSize,
                    style = Stroke(width = 2.6.dp.toPx(), cap = StrokeCap.Round)
                )

                // 2. Progreso activo hasta la velocidad actual
                val activeSweep = SpeedometerMath.speedToProgress(animatedSpeed) *
                    SpeedometerMath.SWEEP_ANGLE_DEGREES
                if (activeSweep > 0.5f) {
                    drawArc(
                        color = NeonNeedleCore.copy(alpha = 0.9f),
                        startAngle = SpeedometerMath.START_ANGLE_DEGREES,
                        sweepAngle = activeSweep,
                        useCenter = false,
                        topLeft = arcTopLeft,
                        size = arcSize,
                        style = Stroke(width = 3.2.dp.toPx(), cap = StrokeCap.Round)
                    )
                }

                // 3. Marcas mayores (cada 20) y menores (cada 10) + etiquetas numéricas
                numberPaint.textSize = 10.5.dp.toPx()
                unitPaint.textSize = 9.5.dp.toPx()
                digitalPaint.textSize = 22.dp.toPx()

                for (value in 0..SpeedometerMath.MAX_SPEED_KMH.toInt() step SpeedometerMath.MINOR_STEP_KMH) {
                    val isMajor = value % SpeedometerMath.MAJOR_STEP_KMH == 0
                    val angleDeg = SpeedometerMath.speedToNeedleAngleDegrees(value.toFloat())
                    val angleRad = angleDeg * (PI / 180.0)
                    val cosA = cos(angleRad).toFloat()
                    val sinA = sin(angleRad).toFloat()

                    val outerR = radius - 3.dp.toPx()
                    val innerR = outerR - if (isMajor) 10.dp.toPx() else 5.5.dp.toPx()

                    drawLine(
                        color = if (isMajor) TickWhite else TickMuted,
                        start = Offset(center.x + cosA * innerR, center.y + sinA * innerR),
                        end = Offset(center.x + cosA * outerR, center.y + sinA * outerR),
                        strokeWidth = if (isMajor) 2.2.dp.toPx() else 1.2.dp.toPx(),
                        cap = StrokeCap.Round
                    )

                    if (isMajor) {
                        val labelR = radius - 22.dp.toPx()
                        val lx = center.x + cosA * labelR
                        val ly = center.y + sinA * labelR + (numberPaint.textSize * 0.35f)
                        drawContext.canvas.nativeCanvas.drawText(
                            value.toString(),
                            lx,
                            ly,
                            numberPaint
                        )
                    }
                }

                // Etiqueta "km/h" superior interior
                drawContext.canvas.nativeCanvas.drawText(
                    "km/h",
                    center.x,
                    center.y - radius * 0.36f,
                    unitPaint
                )

                // 4. Aguja luminosa
                val needleDeg = SpeedometerMath.speedToNeedleAngleDegrees(animatedSpeed)
                val needleRad = needleDeg * (PI / 180.0)
                val cosN = cos(needleRad).toFloat()
                val sinN = sin(needleRad).toFloat()
                val needleLength = radius - 14.dp.toPx()
                val tailLength = 14.dp.toPx()
                val needleStart = Offset(center.x - cosN * tailLength, center.y - sinN * tailLength)
                val needleEnd = Offset(center.x + cosN * needleLength, center.y + sinN * needleLength)

                // Halo neón de la aguja
                drawLine(
                    color = NeonCrimsonGlow.copy(alpha = 0.55f),
                    start = needleStart,
                    end = needleEnd,
                    strokeWidth = 7.dp.toPx(),
                    cap = StrokeCap.Round
                )
                // Núcleo brillante de la aguja
                drawLine(
                    color = NeonNeedleCore,
                    start = needleStart,
                    end = needleEnd,
                    strokeWidth = 2.6.dp.toPx(),
                    cap = StrokeCap.Round
                )

                // Pivote central
                drawCircle(
                    color = NeonCrimsonGlow.copy(alpha = 0.5f),
                    radius = 9.dp.toPx(),
                    center = center
                )
                drawCircle(
                    color = HubDark,
                    radius = 6.dp.toPx(),
                    center = center
                )
                drawCircle(
                    color = NeonNeedleCore,
                    radius = 2.4.dp.toPx(),
                    center = center
                )

                // Lectura digital nítida debajo del pivote
                drawContext.canvas.nativeCanvas.drawText(
                    animatedSpeed.roundToInt().toString(),
                    center.x,
                    center.y + radius * 0.58f,
                    digitalPaint
                )
            }
        }
    }
}
