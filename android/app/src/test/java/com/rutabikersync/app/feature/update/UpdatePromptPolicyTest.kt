package com.rutabikersync.app.feature.update

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Reglas puras de decisión del diálogo de confirmación. */
class UpdatePromptPolicyTest {

    private fun release(
        versionCode: Int,
        mandatory: Boolean = false,
        available: Boolean = true,
        sha256: String = VALID_HASH,
        apkUrl: String = "/downloads/ruta-biker-sync.apk"
    ) = AppUpdateResponse(
        available = available,
        versionCode = versionCode,
        versionName = "0.2.0",
        apkUrl = apkUrl,
        sha256 = sha256,
        releaseNotes = "Notas de la versión",
        mandatory = mandatory
    )

    @Test
    fun `solo se propone una version superior con release publicada`() {
        assertTrue(UpdatePromptPolicy.shouldPrompt(1, release(2)))
        assertFalse(UpdatePromptPolicy.shouldPrompt(2, release(2)))
        assertFalse(UpdatePromptPolicy.shouldPrompt(3, release(2)))
        assertFalse(UpdatePromptPolicy.shouldPrompt(1, release(2, available = false)))
        assertFalse(UpdatePromptPolicy.shouldPrompt(1, release(2, sha256 = "")))
        assertFalse(UpdatePromptPolicy.shouldPrompt(1, release(2, apkUrl = "")))
        assertFalse(UpdatePromptPolicy.shouldPrompt(1, release(2, sha256 = "abc")))
    }

    @Test
    fun `ahora no pospone solo esa version`() {
        assertFalse(UpdatePromptPolicy.shouldPrompt(1, release(7), rejectedVersionCode = 7))
        assertTrue(UpdatePromptPolicy.shouldPrompt(1, release(8), rejectedVersionCode = 7))
        assertTrue(UpdatePromptPolicy.shouldPrompt(1, release(7), rejectedVersionCode = -1))
    }

    @Test
    fun `obligatoria se vuelve a proponer aunque se rechazara antes`() {
        val mandatory = release(5, mandatory = true)
        assertTrue(UpdatePromptPolicy.shouldPrompt(1, mandatory))
        assertTrue(UpdatePromptPolicy.shouldPrompt(1, mandatory, rejectedVersionCode = 5))
        assertFalse(UpdatePromptPolicy.shouldPrompt(5, mandatory))
    }

    private companion object {
        const val VALID_HASH = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
    }
}
