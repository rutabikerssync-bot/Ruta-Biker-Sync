package com.rutabikersync.app.feature.livemap

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Navigation
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.rutabikersync.app.ui.theme.EmeraldMesh
import com.rutabikersync.app.ui.theme.HeritageCopper

/**
 * Ergonomic and high-contrast styling constants for motorcycle cockpit controls.
 */
object CockpitHudStyle {
    const val PRIMARY_TELEMETRY_SP = 16
    const val HIGH_CONTRAST_SURFACE_ALPHA = 0.90f
    const val MIN_GLOVE_CONTROL_DP = 56
    const val MIN_TOUCH_TARGET_DP = 48
    const val TABULAR_NUMERALS_FEATURE = "tnum"
    const val TRANSLUCENT_HUD_SURFACE_ALPHA = 0.68f
    const val TRANSLUCENT_HUD_ACTIVE_ALPHA = 0.80f
    val HighContrastDarkSurface = Color(0xFF0D1117).copy(alpha = HIGH_CONTRAST_SURFACE_ALPHA)
    val TranslucentMapSurface = Color(0xFF141B24).copy(alpha = TRANSLUCENT_HUD_SURFACE_ALPHA)
    val TranslucentMapBorder = Color(0xFFE2E8F0).copy(alpha = 0.16f)
}

/**
 * Glove-safe (`>= 56.dp`) compass toggle with tactile haptic feedback and explicit Spanish a11y label.
 */
@Composable
fun CockpitCompassButton(
    isNorthLocked: Boolean,
    navigationBearingDegrees: Float,
    onToggleNorthLock: () -> Unit,
    modifier: Modifier = Modifier
) {
    val haptic = LocalHapticFeedback.current
    val a11yLabel = if (isNorthLocked) {
        "Brújula con norte fijo, tocar para cambiar a rumbo arriba"
    } else {
        "Brújula con rumbo arriba, tocar para fijar al norte"
    }
    Box(
        modifier = modifier
            .size(CockpitHudStyle.MIN_GLOVE_CONTROL_DP.dp)
            .clip(CircleShape)
            .background(CockpitHudStyle.TranslucentMapSurface)
            .border(
                1.dp,
                if (isNorthLocked) Color(0xFFD92D35).copy(alpha = 0.65f) else CockpitHudStyle.TranslucentMapBorder,
                CircleShape
            )
            .semantics { contentDescription = a11yLabel }
            .clickable {
                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                onToggleNorthLock()
            },
        contentAlignment = Alignment.Center
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center
        ) {
            Icon(
                imageVector = Icons.Default.Navigation,
                contentDescription = null,
                tint = if (isNorthLocked) Color(0xFFF87171) else HeritageCopper,
                modifier = Modifier
                    .size(20.dp)
                    .rotate(if (isNorthLocked) 0f else -navigationBearingDegrees)
            )
            Text(
                text = "N",
                color = Color.White,
                fontWeight = FontWeight.Black,
                fontSize = 12.sp,
                lineHeight = 12.sp
            )
        }
    }
}

/**
 * Glove-safe (`>= 48.dp`) offline corridor status pill for the top-left of the cockpit.
 */
@Composable
fun CockpitOfflineCorridorPill(
    corridorName: String?,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val haptic = LocalHapticFeedback.current
    val hasCorridor = !corridorName.isNullOrBlank()
    Box(
        modifier = modifier
            .heightIn(min = CockpitHudStyle.MIN_TOUCH_TARGET_DP.dp)
            .clip(RoundedCornerShape(24.dp))
            .background(CockpitHudStyle.TranslucentMapSurface)
            .border(
                1.dp,
                if (hasCorridor) EmeraldMesh.copy(alpha = 0.55f) else CockpitHudStyle.TranslucentMapBorder,
                RoundedCornerShape(24.dp)
            )
            .semantics {
                contentDescription = if (hasCorridor) {
                    "Mapa offline activo: $corridorName. Tocar para gestionar mapas sin señal"
                } else {
                    "Abrir gestor de mapas offline sin señal"
                }
            }
            .clickable {
                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                onClick()
            }
            .padding(horizontal = 14.dp, vertical = 10.dp),
        contentAlignment = Alignment.Center
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                modifier = Modifier
                    .size(8.dp)
                    .clip(CircleShape)
                    .background(if (hasCorridor) EmeraldMesh else Color(0xFFCBD5E1))
            )
            Spacer(modifier = Modifier.width(8.dp))
            Text(
                text = if (hasCorridor) "OFFLINE: $corridorName" else "MAPAS OFFLINE",
                color = if (hasCorridor) EmeraldMesh else Color.White,
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold
            )
        }
    }
}
