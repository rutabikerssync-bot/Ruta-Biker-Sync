package com.rutabikersync.app.core.mesh.text

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Almacén volátil en memoria para mensajes tácticos de la sesión de rodada activa.
 * Cumple con la Regla R12: purga total al finalizar la rodada y cero escritura en almacenamiento persistente.
 */
object TacticalChatStore {
    private val _messages = MutableStateFlow<List<TacticalChatMessage>>(emptyList())
    val messages: StateFlow<List<TacticalChatMessage>> = _messages.asStateFlow()

    /**
     * Proveedor dinámico opcional para resolver nombres y avatares reales desde el directorio de la rodada.
     * Retorna Pair(nombreVisible, avatarBase64?).
     */
    var peerProfileResolver: ((UShort) -> Pair<String, String?>?)? = null

    // Búfer LRU en memoria para deduplicar mensajes idénticos recibidos por ráfagas RF de retransmisión
    private val recentIncomingKeys = mutableMapOf<String, Long>()
    private const val DEDUPLICATION_WINDOW_MS = 10_000L

    fun addMessage(message: TacticalChatMessage) {
        if (!message.isOutgoing) {
            if (com.rutabikersync.app.core.moderation.BlockedUsersStore.isBlocked(message.senderShortId.toString())) {
                return
            }
            val key = "${message.senderShortId}:${message.targetShortId}:${message.text.trim()}"
            val now = System.currentTimeMillis()
            synchronized(recentIncomingKeys) {
                recentIncomingKeys.entries.removeAll { now - it.value > DEDUPLICATION_WINDOW_MS }
                val lastSeen = recentIncomingKeys[key]
                if (lastSeen != null && now - lastSeen < DEDUPLICATION_WINDOW_MS) {
                    android.util.Log.d("TacticalChatStore", "Mensaje duplicado descartado por ráfaga RF: $key")
                    return
                }
                recentIncomingKeys[key] = now
            }
        }
        val filteredText = com.rutabikersync.app.core.moderation.UgcModerationFilter.censorObjectionableContent(message.text)
        val sanitizedMessage = if (filteredText == message.text) message else message.copy(text = filteredText)
        val list = _messages.value.toMutableList()
        list.add(sanitizedMessage)
        _messages.value = list
    }

    fun markAckReceived(targetShortId: UShort) {
        _messages.value = _messages.value.map { msg ->
            if (msg.isOutgoing && msg.targetShortId == targetShortId) {
                msg.copy(ackReceived = true, deliveryStatus = DeliveryStatus.ACK_RECEIVED)
            } else {
                msg
            }
        }
    }

    fun markDeliveryStatus(messageId: String, status: DeliveryStatus) {
        _messages.value = _messages.value.map { msg ->
            if (msg.id == messageId) {
                msg.copy(deliveryStatus = status)
            } else {
                msg
            }
        }
    }

    fun purgeR12() {
        synchronized(recentIncomingKeys) {
            recentIncomingKeys.clear()
        }
        _messages.value = emptyList()
    }
}
