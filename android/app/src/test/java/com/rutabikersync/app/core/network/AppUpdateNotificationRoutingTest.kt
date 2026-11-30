package com.rutabikersync.app.core.network

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Enrutado de los dos tipos FCM nuevos y contrato de permisos del instalador. */
class AppUpdateNotificationRoutingTest {

    private fun source(relative: String): String {
        var dir: File? = File(System.getProperty("user.dir") ?: ".")
        while (dir != null) {
            val candidate = File(dir, relative)
            if (candidate.isFile) return candidate.readText()
            dir = dir.parentFile
        }
        error("No se encontró el archivo $relative")
    }

    @Test
    fun `config_updated y app_update usan direct_message_channel`() {
        assertEquals(
            NotificationRouting.CHANNEL_CHAT,
            NotificationRouting.channelFor(NotificationRouting.TYPE_CONFIG_UPDATED)
        )
        assertEquals(
            NotificationRouting.CHANNEL_CHAT,
            NotificationRouting.channelFor(NotificationRouting.TYPE_APP_UPDATE)
        )
        assertEquals(
            NotificationRouting.CHANNEL_CHAT,
            NotificationRouting.channelFor("CONFIG_UPDATED")
        )
        assertTrue(NotificationRouting.defaultTitleForType("app_update").contains("Actualización"))
        assertTrue(NotificationRouting.defaultBodyForType("config_updated").contains("configuración"))
    }

    @Test
    fun `los tipos nuevos no introducen deep-links`() {
        val configLink = NotificationRouting.deepLinkFor(
            NotificationRouting.TYPE_CONFIG_UPDATED,
            mapOf("configVersion" to "2")
        )
        val updateLink = NotificationRouting.deepLinkFor(
            NotificationRouting.TYPE_APP_UPDATE,
            mapOf("versionCode" to "9")
        )
        assertFalse(configLink.startRidePreview)
        assertFalse(configLink.startTacticalChat)
        assertFalse(configLink.startClubTab)
        assertEquals(null, updateLink.rideId)
        assertEquals(null, updateLink.groupId)
    }

    @Test
    fun `manifest declara REQUEST_INSTALL_PACKAGES y file_paths conserva downloads y exports`() {
        val manifest = source("app/src/main/AndroidManifest.xml")
        assertTrue(manifest.contains("android.permission.REQUEST_INSTALL_PACKAGES"))

        val filePaths = source("app/src/main/res/xml/file_paths.xml")
        assertTrue(filePaths.contains("<cache-path name=\"exports\" path=\"exports/\" />"))
        assertTrue(filePaths.contains("<cache-path name=\"downloads\" path=\"downloads/\" />"))
    }
}
