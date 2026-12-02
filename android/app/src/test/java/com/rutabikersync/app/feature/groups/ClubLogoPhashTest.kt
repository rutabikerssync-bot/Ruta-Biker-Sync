package com.rutabikersync.app.feature.groups

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Evita que la creación de clubes vuelva a compartir la misma huella R5.2. */
class ClubLogoPhashTest {

    @Test
    fun `genera 16 caracteres hexadecimales en minuscula`() {
        repeat(50) {
            val hash = ClubLogoPhash.random()
            assertEquals(16, hash.length)
            assertTrue("Hash no hexadecimal: $hash", hash.all { it in "0123456789abcdef" })
        }
    }

    @Test
    fun `no repite el placeholder historico ni huellas entre clubes`() {
        val values = (1..100).map { ClubLogoPhash.random() }.toSet()
        assertEquals(100, values.size)
        assertFalse(values.contains(ClubLogoPhash.LEGACY_PLACEHOLDER))
    }
}
