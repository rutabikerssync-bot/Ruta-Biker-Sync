package com.rutabikersync.app.ui.navigation

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.rutabikersync.app.R
import com.rutabikersync.app.core.uxtest.UxTestTracker

/**
 * Cabecera decorativa de la tarjeta de PARTICIPANTES: imagen de la antigua
 * card 3 convertida desde card3.2.png. No tiene ninguna acción asociada.
 */
@Composable
fun ParticipantsHeaderBanner() {
    Box(modifier = Modifier.fillMaxWidth().height(195.dp)) {
        Image(
            painter = painterResource(id = R.drawable.card_participantes),
            contentDescription = null,
            modifier = Modifier.matchParentSize(),
            alignment = Alignment.TopCenter,
            contentScale = ContentScale.Crop
        )
    }
}

/** Etiqueta negra de sección, coherente con el resto de tarjetas de Rodadas. */
@Composable
private fun SectionBadge(text: String) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(12.dp))
            .background(Color.Black.copy(alpha = 0.85f))
            .border(1.dp, Color(0xFFC5A059), RoundedCornerShape(12.dp))
            .padding(horizontal = 10.dp, vertical = 4.dp)
    ) {
        Text(text = text, color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold)
    }
}

/**
 * Ruta Libre: rodada solitaria disponible para TODOS (con o sin club).
 * No toca el ciclo de la rodada de club: solo abre el planner o la cabina local.
 */
@Composable
fun RutaLibreCard(onPlan: () -> Unit, onStart: () -> Unit) {
    val haptic = LocalHapticFeedback.current
    Box(modifier = Modifier.fillMaxWidth().heightIn(min = 240.dp)) {
        Image(
            painter = painterResource(id = R.drawable.card_rodada_solitaria),
            contentDescription = null,
            modifier = Modifier.matchParentSize(),
            alignment = Alignment.TopCenter,
            contentScale = ContentScale.Crop
        )
        Box(
            modifier = Modifier
                .matchParentSize()
                .background(
                    Brush.verticalGradient(
                        colors = listOf(
                            Color.Black.copy(alpha = 0.55f),
                            Color.Transparent,
                            Color.Black.copy(alpha = 0.72f)
                        )
                    )
                )
        )
        Row(
            modifier = Modifier.fillMaxWidth().align(Alignment.TopStart).padding(14.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.Top
        ) {
            Text(
                text = stringResource(id = R.string.rides_free_ride_title),
                color = Color.White,
                fontWeight = FontWeight.Bold,
                fontSize = 16.sp,
                modifier = Modifier.weight(1f)
            )
            Spacer(modifier = Modifier.width(8.dp))
            SectionBadge(text = stringResource(id = R.string.rides_free_ride_badge))
        }
        Column(modifier = Modifier.fillMaxWidth().align(Alignment.BottomStart).padding(14.dp)) {
            Text(
                text = stringResource(id = R.string.rides_free_ride_desc),
                color = Color(0xFFE2E8F0),
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium
            )
        }
    }

    Spacer(modifier = Modifier.height(10.dp))
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        OutlinedButton(
            onClick = {
                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                UxTestTracker.logEvent("RODADAS_HOME", "TAP_PLAN_ROUTE", "btn_crear_ruta_solitaria")
                onPlan()
            },
            modifier = Modifier
                .weight(1f)
                .heightIn(min = 48.dp),
            colors = androidx.compose.material3.ButtonDefaults.outlinedButtonColors(
                contentColor = Color.White
            ),
            border = androidx.compose.foundation.BorderStroke(1.2.dp, Color(0xFF38BDF8))
        ) {
            Text(
                text = stringResource(id = R.string.rides_btn_plan_free_ride),
                fontSize = 12.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1
            )
        }

        Button(
            onClick = {
                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                UxTestTracker.logEvent("RODADAS_HOME", "TAP_START_RIDE", "btn_iniciar_ruta_libre")
                onStart()
            },
            modifier = Modifier
                .weight(1f)
                .heightIn(min = 48.dp),
            colors = ButtonDefaults.buttonColors(
                containerColor = Color(0xFFDF6E32),
                contentColor = Color.White
            )
        ) {
            Text(
                text = stringResource(id = R.string.rides_btn_start_free_ride),
                fontSize = 13.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1
            )
        }
    }
}
