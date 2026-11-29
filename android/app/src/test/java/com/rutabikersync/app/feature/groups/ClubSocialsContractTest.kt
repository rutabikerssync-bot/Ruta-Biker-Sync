package com.rutabikersync.app.feature.groups

import com.rutabikersync.app.core.clubroutes.ClubRouteEntity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/** Rodadas Abiertas: las redes del club son opcionales y nunca contienen datos de contacto directo. */
class ClubSocialsContractTest {
    private fun club() = ClubGroupModel(
        id = "club-1",
        countryCode = "MX",
        name = "Club Prueba",
        nameNormalized = "club prueba",
        logoPhashHex = "0000000000000000",
        principalLeaderId = "leader-1",
        leaderIds = listOf("leader-1"),
        members = emptyList()
    )

    @Test
    fun `redes del club no vienen configuradas por defecto`() {
        val group = club()
        assertNull(group.facebookUrl)
        assertNull(group.instagramUrl)
        assertNull(group.whatsappGroupUrl)
    }

    @Test
    fun `las redes se pueden publicar sin tocar identidad sensible`() {
        val group = club().copy(
            facebookUrl = "https://facebook.com/club",
            instagramUrl = "https://instagram.com/club",
            whatsappGroupUrl = "https://chat.whatsapp.com/club"
        )
        assertEquals("https://facebook.com/club", group.facebookUrl)
        assertEquals("https://instagram.com/club", group.instagramUrl)
        assertEquals("https://chat.whatsapp.com/club", group.whatsappGroupUrl)
    }

    @Test
    fun `la cache local de rutas es privada por defecto`() {
        val route = ClubRouteEntity(
            id = "route-1",
            groupId = "club-1",
            createdBy = "leader-1",
            title = "Rodada privada"
        )
        assertFalse(route.isPublic)
        assertNull(route.publicSlug)
    }
}
