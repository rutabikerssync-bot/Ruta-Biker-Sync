package com.rutabikersync.app.feature.update

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Parseo del contrato público sin Android framework. */
class AppUpdateParsingTest {

    @Test
    fun `config se lee desde values maintenanceBanner`() {
        val json = """
            {"configVersion":1,"values":{"maintenanceBanner":{"enabled":false,"title":"Mantenimiento","message":""}}}
        """.trimIndent()

        val config = AppUpdateJson.parseConfig(json)

        assertEquals(1, config.configVersion)
        assertFalse(config.values.maintenanceBanner.enabled)
        assertEquals("Mantenimiento", config.values.maintenanceBanner.title)
        assertEquals("", config.values.maintenanceBanner.message)
    }

    @Test
    fun `update disponible conserva ruta relativa y sha256`() {
        val json = """
            {"available":true,"versionCode":7,"versionName":"0.2.0","apkUrl":"/downloads/ruta-biker-sync.apk","sha256":"abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789","releaseNotes":"Mejoras de malla","mandatory":false}
        """.trimIndent()

        val update = AppUpdateJson.parseUpdate(json)

        assertTrue(UpdatePromptPolicy.hasPublishedRelease(update))
        assertEquals(7, update.versionCode)
        assertEquals("/downloads/ruta-biker-sync.apk", update.apkUrl)
        assertEquals("Mejoras de malla", update.releaseNotes)
        assertEquals(
            "http://127.0.0.1:3000/downloads/ruta-biker-sync.apk",
            AppUpdateUrls.resolve("http://127.0.0.1:3000/", update.apkUrl)
        )
    }

    @Test
    fun `sin release publicada no se descarga ni se muestra dialogo`() {
        val json = """
            {"available":false,"versionCode":1,"versionName":"0.1.0","apkUrl":"/downloads/ruta-biker-sync.apk","sha256":"","releaseNotes":"","mandatory":false}
        """.trimIndent()

        val update = AppUpdateJson.parseUpdate(json)

        assertFalse(UpdatePromptPolicy.hasPublishedRelease(update))
        assertFalse(UpdatePromptPolicy.shouldPrompt(currentVersionCode = 1, update = update))
    }

    @Test
    fun `version expone campos nuevos sin perder los actuales`() {
        val json = """
            {"minVersionCode":4,"forceUpdate":true,"updateUrl":"/v1/app/update","releaseNotes":"Beta","configVersion":3,"update":{"available":true,"versionCode":9,"versionName":"0.3.0","apkUrl":"/downloads/ruta-biker-sync.apk","sha256":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","releaseNotes":"Nueva malla","mandatory":true},"campoFuturo":123}
        """.trimIndent()

        val version = AppUpdateJson.parseVersion(json)

        assertEquals(4, version.minVersionCode)
        assertTrue(version.forceUpdate)
        assertEquals(3, version.configVersion)
        assertEquals(9, version.update.versionCode)
        assertTrue(version.update.mandatory)
    }

    @Test
    fun `campos desconocidos y JSON invalido no rompen el parseo`() {
        val config = AppUpdateJson.parseConfig("""{"configVersion":2,"values":{"maintenanceBanner":{"enabled":true}},"extra":"x"}""")
        assertTrue(config.values.maintenanceBanner.enabled)

        assertEquals(AppConfigResponse(), AppUpdateJson.parseConfig("{no-es-json"))
        assertEquals(AppUpdateResponse(), AppUpdateJson.parseUpdate("{no-es-json"))
    }

    @Test
    fun `apkUrl solo se resuelve como ruta del origen configurado`() {
        assertEquals(
            "https://ruta-biker-sync.onrender.com/downloads/ruta-biker-sync.apk",
            AppUpdateUrls.resolve("https://ruta-biker-sync.onrender.com/", "/downloads/ruta-biker-sync.apk")
        )
        assertNull(AppUpdateUrls.resolve("https://example.com", "https://otro-dominio.invalid/apk.apk"))
        assertNull(AppUpdateUrls.resolve("https://example.com", "//otro-dominio.invalid/apk.apk"))
        assertNull(AppUpdateUrls.resolve("https://example.com", "/downloads/../secreto.apk"))
        assertNull(AppUpdateUrls.resolve("https://example.com", "/downloads/apk.apk?token=1"))
    }
}
