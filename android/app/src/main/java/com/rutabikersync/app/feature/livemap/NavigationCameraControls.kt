package com.rutabikersync.app.feature.livemap

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material.icons.filled.MyLocation
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.rutabikersync.app.ui.theme.HeritageCopper

/**
 * Control compacto de re-centrado de cámara bajo la brújula N.
 * Se define fuera de `LiveMapScreen` para no incrementar el método de ART.
 */
@Composable
fun NavigationCameraControls(
    navCameraMode: NavCameraMode,
    onRecenter: () -> Unit,
    onOverview: (() -> Unit)? = null,
    modifier: Modifier = Modifier
) {
    Column(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(8.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        NavCameraChip(
            icon = Icons.Default.MyLocation,
            label = "Re-centrar",
            a11yLabel = "Re-centrar cámara en mi motocicleta",
            active = navCameraMode == NavCameraMode.FOLLOW_HEADING_3D,
            onClick = onRecenter
        )
        if (onOverview != null) {
            NavCameraChip(
                icon = Icons.Default.Groups,
                label = "Convoy",
                a11yLabel = "Mostrar vista general del convoy y ruta",
                active = navCameraMode == NavCameraMode.ROUTE_OVERVIEW,
                onClick = onOverview
            )
        }
    }
}

@Composable
private fun NavCameraChip(
    icon: ImageVector,
    label: String,
    a11yLabel: String,
    active: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val haptic = LocalHapticFeedback.current
    Column(
        modifier = modifier
            .widthIn(min = 74.dp)
            .heightIn(min = CockpitHudStyle.MIN_GLOVE_CONTROL_DP.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(
                if (active) HeritageCopper.copy(alpha = CockpitHudStyle.TRANSLUCENT_HUD_ACTIVE_ALPHA)
                else CockpitHudStyle.TranslucentMapSurface
            )
            .border(
                1.dp,
                if (active) Color(0xFFFFEEBA).copy(alpha = 0.35f) else CockpitHudStyle.TranslucentMapBorder,
                RoundedCornerShape(14.dp)
            )
            .semantics { contentDescription = a11yLabel }
            .clickable {
                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                onClick()
            }
            .padding(horizontal = 10.dp, vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = if (active) Color.White else Color(0xFFC5A059),
            modifier = Modifier.size(20.dp)
        )
        Text(
            text = label,
            color = Color.White,
            fontWeight = FontWeight.Bold,
            fontSize = 12.sp,
            lineHeight = 14.sp
        )
    }
}
