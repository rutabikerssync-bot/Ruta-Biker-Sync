package com.rutabikersync.app.feature.splash

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * El splash es solo visual: la comprobación de versión no puede estar en su
 * camino crítico, o el primer arranque vuelve a esperar a la red.
 */
class SplashNonBlockingTest {

    private fun source(relative: String): String {
        var dir: File? = File(System.getProperty("user.dir") ?: ".")
        while (dir != null) {
            val candidate = File(dir, relative)
            if (candidate.isFile) return candidate.readText()
            dir = dir.parentFile
        }
        error("No se encontró el fuente $relative")
    }

    private val splash = source(
        "app/src/main/java/com/rutabikersync/app/feature/splash/SplashScreen.kt"
    )
    private val activity = source(
        "app/src/main/java/com/rutabikersync/app/MainActivity.kt"
    )

    @Test
    fun `el splash no espera la version del backend`() {
        assertFalse(splash.contains("checkAppVersion("))
        assertTrue(splash.contains("onNavigateToApp()"))
    }

    @Test
    fun `MainActivity comprueba la version y muestra el dialogo bloqueante`() {
        assertTrue(activity.contains("checkAppVersion()"))
        assertTrue(activity.contains("ForceUpdateDialog("))
        assertTrue(activity.contains("mustForceUpdate"))
    }
}
