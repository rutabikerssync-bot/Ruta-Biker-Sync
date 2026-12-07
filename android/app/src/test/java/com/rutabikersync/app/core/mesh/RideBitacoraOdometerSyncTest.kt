package com.rutabikersync.app.core.mesh

import com.rutabikersync.app.core.transport.SimulatedBleMedium
import com.rutabikersync.app.feature.badges.toTacticalBadges
import com.rutabikersync.app.feature.routes.RideScheduleRepository
import com.rutabikersync.app.testing.SingletonResetRule
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RideBitacoraOdometerSyncTest {

    @get:Rule
    val singletonResetRule = SingletonResetRule()

    @Before
    fun setup() {
        RideScheduleRepository.clearHistory()
    }

    @After
    fun teardown() {
        RideScheduleRepository.clearHistory()
    }

    @Test
    fun `recordCompletedRideWithMetrics conecta kilometraje del odometro con Bitacora sin duplicar rideId`() {
        RideScheduleRepository.recordCompletedRideWithMetrics(
            title = "Rodada Los Teques",
            originName = "Punto de salida",
            destinationName = "Panamericana Km 24",
            distanceKm = 12.4,
            meshKm = 12.4,
            durationMinutes = 25,
            xpEarned = 124,
            clubName = "Ruta Bikers",
            confirmedParticipantsCount = 2,
            rideId = "ride_48be967a"
        )
        // Re-registro idempotente con mismo rideId no debe duplicar
        RideScheduleRepository.recordCompletedRideWithMetrics(
            title = "Rodada Los Teques",
            originName = "Punto de salida",
            destinationName = "Panamericana Km 24",
            distanceKm = 12.4,
            meshKm = 12.4,
            durationMinutes = 25,
            xpEarned = 124,
            clubName = "Ruta Bikers",
            confirmedParticipantsCount = 2,
            rideId = "ride_48be967a"
        )

        val history = RideScheduleRepository.rideHistory.value
        assertEquals(1, history.size)
        assertEquals(12.4, history[0].distanceKm, 0.01)
        assertEquals(12.4, history[0].meshKm, 0.01)
        assertEquals("Rodada Los Teques", history[0].title)
    }

    @Test
    fun `odometro de RideSessionController acumula km con peer en convoy y rodada simulada no dispara onRideBitacoraRecorded`() = runTest(kotlinx.coroutines.test.UnconfinedTestDispatcher()) {
        RideScheduleRepository.clearHistory()
        val secretKey = ByteArray(32) { (it + 2).toByte() }
        val medium = SimulatedBleMedium()
        val controller = RideSessionController(
            scope = backgroundScope,
            bleTransportFactory = { null },
            simulatedMedium = medium
        )
        val peerController = RideSessionController(
            scope = backgroundScope,
            bleTransportFactory = { null },
            simulatedMedium = medium
        )

        var captured: RideSessionController.CompletedRideBitacoraSummary? = null
        controller.onRideBitacoraRecorded = { captured = it }

        controller.startRide(
            rideId = "sim-ride-1",
            localShortId = 1u,
            expectedPeerShortIds = setOf(2u),
            rideSecretKey = secretKey,
            forceSimulatedTransport = true,
            enablePeriodicHeartbeatLoop = false
        )
        peerController.startRide(
            rideId = "sim-ride-1",
            localShortId = 2u,
            expectedPeerShortIds = setOf(1u),
            rideSecretKey = secretKey,
            forceSimulatedTransport = true,
            enablePeriodicHeartbeatLoop = false
        )
        peerController.emitHeartbeatNow(System.currentTimeMillis())
        controller.updateLocalTelemetry(latitude = 10.3400, longitude = -67.0300, speedKmh = 40)
        controller.updateLocalTelemetry(latitude = 10.3500, longitude = -67.0300, speedKmh = 40)

        val accumulated = controller.meshOdometer?.totalAccumulatedKm ?: 0.0
        assertTrue("El odometro debe acumular >= 1.0 km, fue $accumulated", accumulated >= 1.0)

        peerController.stopAll()
        controller.stopAll()

        assertNull(captured)
        assertTrue(RideScheduleRepository.rideHistory.value.isEmpty())
    }

    @Test
    fun `recordCompletedRideWithMetrics conserva meshKm real distinto del total personal`() {
        RideScheduleRepository.recordCompletedRideWithMetrics(
            title = "Rodada Mixta",
            originName = "Salida",
            destinationName = "Meta",
            distanceKm = 12.4,
            meshKm = 7.1,
            durationMinutes = 30,
            xpEarned = 71,
            clubName = "Ruta Bikers",
            confirmedParticipantsCount = 3,
            rideId = "ride_mesh_real_1"
        )

        val history = RideScheduleRepository.rideHistory.value
        assertEquals(1, history.size)
        assertEquals(12.4, history[0].distanceKm, 0.01)
        assertEquals(7.1, history[0].meshKm, 0.01)
    }

    @Test
    fun `toTacticalBadges refleja estado real de insignias del expediente`() {
        val items = listOf(
            com.rutabikersync.app.feature.badges.BadgeItem(
                id = "km_primeros_pasos",
                code = "primeros_pasos",
                name = "Primeros Pasos",
                description = "10 km en malla",
                family = com.rutabikersync.app.feature.badges.BadgeFamily.KILOMETRAJE,
                iconRes = com.rutabikersync.app.R.drawable.ic_achieve_aventurero,
                unlocked = true,
                maxProgress = 10.0,
                unit = "km"
            ),
            com.rutabikersync.app.feature.badges.BadgeItem(
                id = "km_aventurero",
                code = "aventurero",
                name = "Aventurero",
                description = "5000 km en malla",
                family = com.rutabikersync.app.feature.badges.BadgeFamily.KILOMETRAJE,
                iconRes = com.rutabikersync.app.R.drawable.ic_achieve_aventurero,
                unlocked = false,
                maxProgress = 5000.0,
                unit = "km"
            )
        )

        val tactical = items.toTacticalBadges()
        assertEquals(2, tactical.size)
        assertTrue(tactical[0].isUnlocked)
        assertEquals("Primeros Pasos", tactical[0].title)
        assertEquals("BRONCE", tactical[0].tier)
        assertEquals(false, tactical[1].isUnlocked)
        assertEquals("ORO", tactical[1].tier)
    }
}
