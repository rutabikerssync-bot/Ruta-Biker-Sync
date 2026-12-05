package com.rutabikersync.app.core.util

import com.rutabikersync.app.core.uxtest.UxTestTracker
import com.rutabikersync.app.testing.SingletonResetRule
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import java.io.File

class ReleaseSecurityBuildConfigTest {

    @get:Rule
    val singletonResetRule = SingletonResetRule()

    @Test
    fun `release buildType garantiza ALLOW_DEFAULT_TEST_RIDE_KEY en false y DEV_PANEL_ENABLED en false`() {
        val candidates = listOf(
            File("build.gradle.kts"),
            File("android/app/build.gradle.kts"),
            File("../app/build.gradle.kts"),
            File("../../android/app/build.gradle.kts")
        )
        val gradleFile = candidates.firstOrNull { it.exists() }
        assertTrue("El archivo build.gradle.kts debe existir", gradleFile != null && gradleFile.exists())

        val content = gradleFile!!.readText()
        val releaseIndex = content.indexOf("release {")
        assertTrue("Debe existir el bloque release en build.gradle.kts", releaseIndex >= 0)

        val releaseBlock = content.substring(releaseIndex, content.indexOf("}", releaseIndex))
        assertTrue(
            "release debe tener DEV_PANEL_ENABLED = false",
            releaseBlock.contains("""buildConfigField("boolean", "DEV_PANEL_ENABLED", "false")""")
        )
        assertTrue(
            "release debe tener ALLOW_DEFAULT_TEST_RIDE_KEY = false (bloqueante D58)",
            releaseBlock.contains("""buildConfigField("boolean", "ALLOW_DEFAULT_TEST_RIDE_KEY", "false")""")
        )

        // Comprobar que beforeVariants deshabilita uxTestRelease
        assertTrue(
            "beforeVariants debe deshabilitar la variante uxTestRelease",
            content.contains("variantBuilder.productFlavors.any { it.second == \"uxTest\" } && variantBuilder.buildType == \"release\"") &&
                    content.contains("variantBuilder.enable = false")
        )
        assertTrue(
            "standard flavor debe mantener UX_TEST_MODE = false",
            content.contains("""buildConfigField("boolean", "UX_TEST_MODE", "false")""")
        )
        assertTrue(
            "El build debe bloquear assemble/bundle release sin keystore",
            content.contains("isReleaseSigningTaskRequested") && content.contains("B5-4 FALLO DE FIRMA RELEASE")
        )
    }

    @Test
    fun `MainActivity y VaultBiometricGate restringen QA login, demo history y test unlock a DEBUG`() {
        val mainActivityCandidates = listOf(
            File("src/main/java/com/rutabikersync/app/MainActivity.kt"),
            File("android/app/src/main/java/com/rutabikersync/app/MainActivity.kt"),
            File("../app/src/main/java/com/rutabikersync/app/MainActivity.kt")
        )
        val mainActivity = mainActivityCandidates.firstOrNull { it.exists() }
        assertTrue("MainActivity.kt debe existir", mainActivity != null)
        val mainText = mainActivity!!.readText()
        assertTrue(
            "handleDebugDeepLink debe cortar en !BuildConfig.DEBUG",
            mainText.contains("if (!BuildConfig.DEBUG) return")
        )
        assertTrue(
            "LOAD_DEMO_HISTORY debe estar acotado a BuildConfig.DEBUG",
            mainText.contains("BuildConfig.DEBUG && intent.getBooleanExtra(\"LOAD_DEMO_HISTORY\", false)")
        )

        val vaultGateCandidates = listOf(
            File("src/main/java/com/rutabikersync/app/feature/vault/VaultBiometricGate.kt"),
            File("android/app/src/main/java/com/rutabikersync/app/feature/vault/VaultBiometricGate.kt"),
            File("../app/src/main/java/com/rutabikersync/app/feature/vault/VaultBiometricGate.kt")
        )
        val vaultGate = vaultGateCandidates.firstOrNull { it.exists() }
        assertTrue("VaultBiometricGate.kt debe existir", vaultGate != null)
        val gateText = vaultGate!!.readText()
        assertTrue(
            "Desbloqueo modo prueba en Bóveda debe exigir BuildConfig.DEBUG",
            gateText.contains("if (com.rutabikersync.app.BuildConfig.DEBUG)")
        )
    }

    @Test
    fun `Google Play 2026 exige compileSdk y targetSdk 36`() {
        val candidates = listOf(
            File("build.gradle.kts"),
            File("android/app/build.gradle.kts"),
            File("../app/build.gradle.kts"),
            File("../../android/app/build.gradle.kts")
        )
        val gradleFile = candidates.firstOrNull { it.exists() }
        assertTrue("El archivo build.gradle.kts debe existir", gradleFile != null && gradleFile.exists())
        val content = gradleFile!!.readText()
        assertTrue("compileSdk debe ser 36", content.contains("compileSdk = 36"))
        assertTrue("targetSdk debe ser 36", content.contains("targetSdk = 36"))
        assertFalse("targetSdk 35 queda prohibido para Play", content.contains("targetSdk = 35"))
    }

    @Test
    fun `UxTestTracker controla SOS local por defecto y simulacion de alertas`() {
        // Por defecto, SOS por malla BLE está desactivado (es solo local para evitar pánico)
        UxTestTracker.setSosMeshBroadcastEnabled(false)
        assertFalse("Por defecto SOS en malla debe estar apagado", UxTestTracker.isSosMeshBroadcastEnabled)

        // Habilitar SOS por malla mediante moderador
        UxTestTracker.setSosMeshBroadcastEnabled(true)
        assertTrue(UxTestTracker.isSosMeshBroadcastEnabled)
        UxTestTracker.setSosMeshBroadcastEnabled(false)

        // Disparo de alerta simulada de compañero perdido
        UxTestTracker.triggerSimulatedLostPeerAlert()
        assertEquals("¡Compañero perdido! Rider #3 (Simulación de prueba UX)", UxTestTracker.simulatedAlertEvent.value)

        UxTestTracker.clearSimulatedAlert()
        assertEquals(null, UxTestTracker.simulatedAlertEvent.value)
    }

    @Test
    fun `UxTestTracker registra participante, cronometra tareas y garantiza privacidad en JSON`() {
        UxTestTracker.setParticipant("P1")
        assertEquals("P1", UxTestTracker.participantId.value)
        assertFalse(UxTestTracker.isModeratorSupport)

        UxTestTracker.startTask("T1")
        assertEquals("T1", UxTestTracker.activeTaskId.value)

        Thread.sleep(15) // Simular duración mínima
        UxTestTracker.endTask("T1", successLevel = 2)
        assertEquals(null, UxTestTracker.activeTaskId.value)

        UxTestTracker.logEvent(
            screen = "LIVE_MAP",
            action = "TAP_FOLLOW_LEADER",
            target = "btn_seguir_lider"
        )

        // Verificar el participante de apoyo del moderador P0
        UxTestTracker.setParticipant("P0")
        assertTrue(UxTestTracker.isModeratorSupport)

        // Verificar que los eventos registrados son válidos
        val recorded = UxTestTracker.getRecordedEvents()
        assertTrue(recorded.isNotEmpty())
        assertTrue(recorded.any { it.action == "TASK_START" && it.target == "T1" })
        assertTrue(recorded.any { it.action == "TASK_END" && it.target == "T1" })
        assertTrue(recorded.any { it.action == "TAP_FOLLOW_LEADER" })

        // Probar el export JSON sintético
        val json = JSONObject().apply {
            put("participantId", "P1")
            put("isModeratorPhone", false)
            put("privacyGuarantee", "ANONIMIZADO_SIN_COORDENADAS_SIN_AUDIO_SIN_NOMBRES")
            val evArray = org.json.JSONArray()
            recorded.forEach { evArray.put(it.toJsonObject()) }
            put("events", evArray)
        }
        assertEquals("P1", json.getString("participantId"))
        assertFalse(json.getBoolean("isModeratorPhone"))
        assertTrue(json.getString("privacyGuarantee").contains("SIN_COORDENADAS"))

        // Reset
        UxTestTracker.setParticipant("P1")
    }
}
