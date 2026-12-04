package com.rutabikersync.app.core.moderation

import com.rutabikersync.app.core.mesh.text.DeliveryStatus
import com.rutabikersync.app.core.mesh.text.TacticalChatMessage
import com.rutabikersync.app.core.mesh.text.TacticalChatStore
import com.rutabikersync.app.testing.SingletonResetRule
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test

class UgcModerationAndAgeGateTest {

    @get:Rule
    val singletonResetRule = SingletonResetRule()

    @Before
    fun setUp() {
        BlockedUsersStore.clearAll()
        TacticalChatStore.purgeR12()
    }

    @Test
    fun `filtro UGC detecta y censura lenguaje prohibido con acentos o leetspeak`() {
        assertFalse(UgcModerationFilter.containsObjectionableContent("Nos vemos en la bomba Km 24"))
        assertTrue(UgcModerationFilter.containsObjectionableContent("eres un p3nd3j0"))
        assertTrue(UgcModerationFilter.containsObjectionableContent("te voy a matar en la ruta"))

        val censored = UgcModerationFilter.censorObjectionableContent("hola idiota en ruta")
        assertFalse(censored.contains("idiota", ignoreCase = true))
        assertTrue(censored.contains("***"))
    }

    @Test
    fun `TacticalChatStore descarta mensajes de usuarios bloqueados`() {
        BlockedUsersStore.blockUser("7")
        assertTrue(BlockedUsersStore.isBlocked("7"))

        TacticalChatStore.addMessage(
            TacticalChatMessage(
                senderShortId = 7u,
                senderName = "Bloqueado",
                targetShortId = 0u,
                text = "Mensaje que no debe aparecer",
                isOutgoing = false,
                deliveryStatus = DeliveryStatus.SENT
            )
        )
        assertEquals(0, TacticalChatStore.messages.value.size)

        BlockedUsersStore.unblockUser("7")
        assertFalse(BlockedUsersStore.isBlocked("7"))
    }
}
