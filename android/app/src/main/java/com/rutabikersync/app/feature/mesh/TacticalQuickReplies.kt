package com.rutabikersync.app.feature.mesh

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.rutabikersync.app.core.mesh.text.TextMessagePacket

/**
 * One-tap glove-friendly tactical quick reply chip model.
 */
data class TacticalQuickReply(
    val id: String,
    val label: String,
    val payloadText: String
)

object TacticalQuickReplyCatalog {
    val gloveChips: List<TacticalQuickReply> = listOf(
        TacticalQuickReply("fuel", "⛽ Gasolina", "Necesito parada de gasolina"),
        TacticalQuickReply("flat_tire", "🛞 Pinchazo", "Pinchazo en ruta, necesito apoyo"),
        TacticalQuickReply("all_ok", "✅ Todo bien", "Todo bien por aquí, seguimos en formación"),
        TacticalQuickReply("regroup", "🤝 Reagrupar", "Reagrupar convoy en el próximo punto seguro"),
        TacticalQuickReply("pause_5m", "⏱️ Pausa 5m", "Pausa breve de 5 minutos")
    )

    fun allWithinBleByteLimit(): Boolean =
        gloveChips.all { it.payloadText.toByteArray(Charsets.UTF_8).size <= TextMessagePacket.MAX_PLAINTEXT_BYTES }
}

/**
 * Pure smart-scroll policy for tactical chat: auto-scroll only when the rider is
 * already near the bottom; otherwise surface a floating "Nuevos mensajes ↓" chip.
 */
object TacticalSmartScrollPolicy {
    fun isNearBottom(lastVisibleItemIndex: Int, totalItemsCount: Int): Boolean {
        if (totalItemsCount <= 1) return true
        return lastVisibleItemIndex >= totalItemsCount - 2
    }

    fun shouldShowNewMessagesChip(
        lastVisibleItemIndex: Int,
        totalItemsCount: Int,
        unseenCount: Int
    ): Boolean = unseenCount > 0 && !isNearBottom(lastVisibleItemIndex, totalItemsCount)
}

@Composable
fun TacticalQuickReplyRow(
    onSelectChip: (TacticalQuickReply) -> Unit,
    modifier: Modifier = Modifier
) {
    val haptic = LocalHapticFeedback.current
    Row(
        modifier = modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        TacticalQuickReplyCatalog.gloveChips.forEach { chip ->
            Surface(
                onClick = {
                    haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                    onSelectChip(chip)
                },
                shape = RoundedCornerShape(24.dp),
                color = Color(0xFF1F2430),
                border = BorderStroke(1.2.dp, Color(0xFFC5A059)),
                modifier = Modifier
                    .heightIn(min = 48.dp)
                    .semantics { contentDescription = "Enviar mensaje rápido: ${chip.payloadText}" }
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = chip.label,
                        color = Color(0xFFFFF8EB),
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold
                    )
                }
            }
        }
    }
}

@Composable
fun NewMessagesFloatingChip(
    unseenCount: Int,
    onJumpToLatest: () -> Unit,
    modifier: Modifier = Modifier
) {
    val haptic = LocalHapticFeedback.current
    Surface(
        onClick = {
            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            onJumpToLatest()
        },
        shape = RoundedCornerShape(24.dp),
        color = Color(0xFFC5A059),
        shadowElevation = 6.dp,
        modifier = modifier
            .heightIn(min = 48.dp)
            .semantics { contentDescription = "Ir a los $unseenCount mensajes nuevos" }
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = if (unseenCount > 1) "Nuevos mensajes ($unseenCount) ↓" else "Nuevos mensajes ↓",
                color = Color(0xFF0F1117),
                fontSize = 13.sp,
                fontWeight = FontWeight.ExtraBold
            )
        }
    }
}
