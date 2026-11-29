package com.rutabikersync.app.feature.routes

import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Rodadas Abiertas: la publicación en la web es una decisión explícita del capitán.
 * Ninguna ruta queda pública por accidente al programarla desde el mapa.
 */
class PublicRidesToggleTest {
    private val now = Instant.parse("2026-11-28T12:00:00Z")
    private val future = LocalDateTime.of(2026, 11, 29, 8, 30)

    @Test
    fun `publicar en la web es opt-in por defecto`() {
        val metadata = RideMetadataRules.validate("Rodada Ávila", null, future, ZoneOffset.UTC, now).getOrThrow()
        assertFalse("El valor por defecto NUNCA debe ser público", metadata.isPublic)
        assertFalse(RideMetadataInput("Rodada Ávila", now, null).isPublic)
    }

    @Test
    fun `el capitano puede activar explicitamente la publicacion`() {
        val metadata = RideMetadataRules.validate(
            "Rodada Ávila",
            "Salida pública",
            future,
            ZoneOffset.UTC,
            now,
            isPublic = true
        ).getOrThrow()
        assertTrue(metadata.isPublic)
        assertEquals("Rodada Ávila", metadata.title)
    }

    @Test
    fun `la publicidad no relaja la validacion de metadatos`() {
        assertTrue(
            RideMetadataRules.validate("  ", null, future, ZoneOffset.UTC, now, isPublic = true).isFailure
        )
        assertTrue(
            RideMetadataRules.validate("Rodada", null, future.minusDays(2), ZoneOffset.UTC, now, isPublic = true).isFailure
        )
    }
}
