package com.rutabikersync.app.ui.navigation

import androidx.compose.foundation.BorderStroke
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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.rutabikersync.app.R
import com.rutabikersync.app.ui.components.HeritageEmblemBadge

/**
 * Pure domain/presentation rules for the Rodadas screen, extracted to keep
 * `MainAppScaffold` low-complexity and unit-testable in JVM.
 */
object RodadasPolicy {

    enum class ClubConvocationCta {
        SHOW_LEADER_CREATE,
        SHOW_MEMBER_INFO_ONLY,
        HIDDEN_SCHEDULED,
        HIDDEN_NO_CLUB
    }

    enum class OperationalStatusKind {
        CONVOY_ACTIVE,
        RIDE_ACTIVE,
        CLUB_READY,
        MESH_READY
    }

    fun resolveOperationalStatusKind(
        primaryGroupName: String?,
        rideActiveNow: Boolean,
        participantsCount: Int
    ): OperationalStatusKind = when {
        rideActiveNow && participantsCount > 0 -> OperationalStatusKind.CONVOY_ACTIVE
        rideActiveNow -> OperationalStatusKind.RIDE_ACTIVE
        !primaryGroupName.isNullOrBlank() -> OperationalStatusKind.CLUB_READY
        else -> OperationalStatusKind.MESH_READY
    }

    /**
     * Real operational status subtitle replacing hardcoded fake weather.
     */
    fun operationalStatusSubtitle(
        primaryGroupName: String?,
        rideActiveNow: Boolean,
        participantsCount: Int
    ): String = when (resolveOperationalStatusKind(primaryGroupName, rideActiveNow, participantsCount)) {
        OperationalStatusKind.CONVOY_ACTIVE -> "Convoy activo · $participantsCount pilotos en malla"
        OperationalStatusKind.RIDE_ACTIVE -> "Rodada en curso · Malla BLE activa"
        OperationalStatusKind.CLUB_READY -> "Club: $primaryGroupName · Malla BLE lista"
        OperationalStatusKind.MESH_READY -> "Malla BLE off-grid lista para rodar"
    }

    fun resolveClubConvocationCta(
        hasPrimaryGroup: Boolean,
        canPublishClubRoute: Boolean,
        hasScheduledRide: Boolean
    ): ClubConvocationCta = when {
        !hasPrimaryGroup -> ClubConvocationCta.HIDDEN_NO_CLUB
        hasScheduledRide -> ClubConvocationCta.HIDDEN_SCHEDULED
        canPublishClubRoute -> ClubConvocationCta.SHOW_LEADER_CREATE
        else -> ClubConvocationCta.SHOW_MEMBER_INFO_ONLY
    }
}

/**
 * Top debug toolbar strip rendered in `Scaffold.topBar` ONLY when `BuildConfig.DEV_PANEL_ENABLED`.
 * Placing the DEV entry point in `topBar` guarantees it never overlaps bottom primary CTAs
 * (such as "Registrar y Fundar Club" on the Club screen).
 */
@Composable
fun DebugDevToolbarStrip(
    label: String,
    onOpenDevPanel: () -> Unit,
    modifier: Modifier = Modifier
) {
    val haptic = LocalHapticFeedback.current
    Row(
        modifier = modifier
            .fillMaxWidth()
            .background(Color(0xFF141720))
            .statusBarsPadding()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.End,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Surface(
            onClick = {
                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                onOpenDevPanel()
            },
            shape = RoundedCornerShape(10.dp),
            color = Color(0xFFC5A059),
            modifier = Modifier
                .heightIn(min = 48.dp)
                .semantics { contentDescription = "Abrir panel de desarrollador" }
        ) {
            Box(
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    text = label,
                    color = Color(0xFF0F1117),
                    fontWeight = FontWeight.ExtraBold,
                    fontSize = 12.sp
                )
            }
        }
    }
}

/**
 * Refined Rodadas header with Heritage gold `#C5A059` emblem bevel (`58.dp` / `46.dp`),
 * honest operational status subtitle, and glove-safe `48.dp` Bitácora CTA.
 */
@Composable
fun RodadasHeaderBar(
    title: String,
    statusSubtitle: String,
    historyButtonLabel: String,
    onOpenRideHistory: () -> Unit,
    modifier: Modifier = Modifier
) {
    val haptic = LocalHapticFeedback.current
    Row(
        modifier = modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween
    ) {
        Row(
            modifier = Modifier.weight(1f),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            HeritageEmblemBadge(
                painter = painterResource(id = R.drawable.ic_logo_ruta_biker_sync),
                contentDescription = "Escudo Ruta Biker Sync",
                badgeSize = 50.dp,
                iconSize = 40.dp,
                glowColor = Color(0xFFC5A059)
            )
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = title,
                    color = Color.White,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Black,
                    letterSpacing = 0.4.sp,
                    maxLines = 1,
                    softWrap = false,
                    overflow = TextOverflow.Ellipsis
                )
                Text(
                    text = statusSubtitle,
                    color = Color(0xFFCBD5E1),
                    fontSize = 11.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }

        Spacer(modifier = Modifier.width(6.dp))

        Box(
            modifier = Modifier
                .heightIn(min = 48.dp)
                .clip(RoundedCornerShape(12.dp))
                .background(
                    Brush.verticalGradient(
                        listOf(Color(0xFF2E1C0C), Color(0xFF1E2129))
                    )
                )
                .border(1.2.dp, Color(0xFFC5A059), RoundedCornerShape(12.dp))
                .semantics { contentDescription = historyButtonLabel }
                .clickable {
                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                    onOpenRideHistory()
                }
                .padding(horizontal = 10.dp, vertical = 10.dp),
            contentAlignment = Alignment.Center
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp)
            ) {
                Text("📖", fontSize = 13.sp)
                Text(
                    text = historyButtonLabel,
                    color = Color(0xFFFFEEBA),
                    fontWeight = FontWeight.Bold,
                    fontSize = 11.sp,
                    maxLines = 1,
                    softWrap = false
                )
            }
        }
    }
}

/**
 * Explicit high-contrast error card with glove-safe Retry CTA when club roster fails to load.
 */
@Composable
fun RodadasRosterErrorRetryCard(
    errorMessage: String,
    isRetrying: Boolean,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier
) {
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        color = Color(0xFF3B1219),
        border = BorderStroke(1.2.dp, Color(0xFFF87171))
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Text(
                text = "No se pudo actualizar la convocatoria",
                color = Color(0xFFFECACA),
                fontWeight = FontWeight.Bold,
                fontSize = 14.sp
            )
            Text(
                text = errorMessage,
                color = Color(0xFFFEE2E2),
                fontSize = 13.sp,
                lineHeight = 18.sp
            )
            Button(
                onClick = onRetry,
                enabled = !isRetrying,
                colors = ButtonDefaults.buttonColors(
                    containerColor = Color(0xFFC5A059),
                    contentColor = Color(0xFF0F1117)
                ),
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
            ) {
                if (isRetrying) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(18.dp),
                        strokeWidth = 2.dp,
                        color = Color(0xFF0F1117)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                } else {
                    Icon(
                        imageVector = Icons.Default.Refresh,
                        contentDescription = "Reintentar carga de convocatoria",
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                }
                Text(
                    text = if (isRetrying) "Actualizando..." else "Reintentar",
                    fontWeight = FontWeight.Bold,
                    fontSize = 13.sp
                )
            }
        }
    }
}
