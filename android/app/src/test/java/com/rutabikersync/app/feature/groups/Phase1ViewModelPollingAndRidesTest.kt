package com.rutabikersync.app.feature.groups

import androidx.lifecycle.viewModelScope
import com.rutabikersync.app.core.clubroutes.ClubRouteEntity
import com.rutabikersync.app.core.network.ClubApiClient
import com.rutabikersync.app.core.network.TokenCipherStore
import com.rutabikersync.app.feature.routes.RideScheduleRepository
import com.rutabikersync.app.testing.MainDispatcherRule
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

@OptIn(ExperimentalCoroutinesApi::class)
class Phase1ViewModelPollingAndRidesTest {

    private class InMemoryTokenStore : TokenCipherStore {
        override val isUsingHardwareAndroidKeystore: Boolean = false
        override val requiresRelogin: Boolean = false
        private var refreshToken: String? = null
        override fun saveRefreshToken(refreshToken: String) {
            this.refreshToken = refreshToken
        }
        override fun loadRefreshToken(): String? = refreshToken
        override fun clear() {
            refreshToken = null
        }
    }

    @get:Rule
    val mainDispatcherRule = MainDispatcherRule { StandardTestDispatcher() }

    private val testDispatcher get() = mainDispatcherRule.testDispatcher
    private lateinit var serverSocket: ServerSocket
    private lateinit var serverThread: Thread
    private val running = AtomicBoolean(true)
    private lateinit var baseUrl: String
    private val groupsGetCount = AtomicInteger(0)
    private val ridesGetCount = AtomicInteger(0)
    private val completedRouteRosterGets = AtomicInteger(0)
    private val createdViewModels = mutableListOf<Phase1ViewModel>()

    @Before
    fun setUp() {
        groupsGetCount.set(0)
        ridesGetCount.set(0)
        completedRouteRosterGets.set(0)
        running.set(true)

        serverSocket = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
        baseUrl = "http://127.0.0.1:${serverSocket.localPort}"
        serverThread = thread(isDaemon = true, name = "test-http-stub") {
            while (running.get()) {
                try {
                    val socket = serverSocket.accept()
                    socket.use { s ->
                        val reader = BufferedReader(InputStreamReader(s.getInputStream()))
                        val requestLine = reader.readLine() ?: return@use
                        while (true) {
                            val line = reader.readLine() ?: break
                            if (line.isEmpty()) break
                        }
                        val path = requestLine.split(" ").getOrNull(1).orEmpty()
                        val body = when {
                            path == "/health" -> """{"status":"ok"}"""
                            path.substringBefore('?') == "/v1/groups" -> {
                                groupsGetCount.incrementAndGet()
                                """{"groups":[]}"""
                            }
                            path.startsWith("/v1/rides/") -> {
                                ridesGetCount.incrementAndGet()
                                """{"participants":[]}"""
                            }
                            path == "/v1/routes/route-manual-return/roster" -> {
                                """{"route":{"id":"route-manual-return","starts_at":"2026-11-20T08:00:00Z","outbound_started_at":"2026-11-20T08:05:00Z","destination_reached_at":"2026-11-20T11:30:00Z","return_started_at":"2026-11-20T14:00:00Z","completed_at":null},"participants":[]}"""
                            }
                            path == "/v1/routes/route-completed-live/roster" -> {
                                completedRouteRosterGets.incrementAndGet()
                                """{"route":{"id":"route-completed-live","starts_at":"2026-12-08T06:05:00Z","outbound_started_at":"2026-12-08T06:10:00Z","destination_reached_at":"2026-12-08T10:00:00Z","return_started_at":"2026-12-08T14:00:00Z","completed_at":"2026-12-08T20:50:00Z"},"participants":[]}"""
                            }
                            path == "/v1/routes/route-completed-live/complete" -> {
                                """{"route":{"id":"route-completed-live","status":"completed","completed_at":"2026-12-08T20:50:00Z"},"changed":true}"""
                            }
                            path == "/v1/groups/g-complete/routes" -> {
                                """{"groupId":"g-complete","routes":[{"id":"route-completed-live","group_id":"g-complete","created_by":"leader-1","title":"Cerrada","starts_at":"2026-12-08T06:05:00Z","status":"completed","outbound_started_at":"2026-12-08T06:10:00Z","destination_reached_at":"2026-12-08T10:00:00Z","return_started_at":"2026-12-08T14:00:00Z","completed_at":"2026-12-08T20:50:00Z"}]}"""
                            }
                            else -> """{}"""
                        }
                        val bodyBytes = body.toByteArray(Charsets.UTF_8)
                        val headers =
                            "HTTP/1.1 200 OK\r\n" +
                                "Content-Type: application/json\r\n" +
                                "Content-Length: ${bodyBytes.size}\r\n" +
                                "Connection: close\r\n\r\n"
                        s.getOutputStream().apply {
                            write(headers.toByteArray(Charsets.US_ASCII))
                            write(bodyBytes)
                            flush()
                        }
                    }
                } catch (_: SocketException) {
                    // Server closed during tearDown
                }
            }
        }
    }

    @After
    fun tearDown() {
        createdViewModels.forEach { it.viewModelScope.cancel() }
        createdViewModels.clear()
        running.set(false)
        runCatching { serverSocket.close() }
        runCatching { serverThread.join(1_000) }
    }

    @Test
    fun `en una hora virtual Phase1ViewModel no supera 60 GET a v1 groups y no consulta v1 rides en polling`() {
        val apiClient = ClubApiClient(
            baseUrl = baseUrl,
            tokenStore = InMemoryTokenStore(),
            ioDispatcher = testDispatcher
        )
        val repo = ClubRepository(apiClient = apiClient)
        val vm = Phase1ViewModel(
            repository = repo,
            syncDispatcher = testDispatcher,
            ioDispatcher = testDispatcher
        ).also { createdViewModels.add(it) }

        val stepMs = 5_000L
        val totalSteps = (3_600_000L / stepMs).toInt()
        for (step in 0 until totalSteps) {
            testDispatcher.scheduler.advanceTimeBy(stepMs)
            testDispatcher.scheduler.runCurrent()
        }
        testDispatcher.scheduler.runCurrent()

        val count = groupsGetCount.get()
        assertTrue(
            "Se esperaban entre 1 y 60 GET /v1/groups en 1 hora, pero hubo $count (vm=${vm.hashCode()})",
            count in 1..60
        )
        assertEquals(
            "El polling de grupos no debe disparar peticiones a /v1/rides",
            0,
            ridesGetCount.get()
        )
    }

    @Test
    fun `syncWithBackend aplica debounce ante rafagas de llamadas`() {
        val apiClient = ClubApiClient(
            baseUrl = baseUrl,
            tokenStore = InMemoryTokenStore(),
            ioDispatcher = testDispatcher
        )
        val repo = ClubRepository(apiClient = apiClient)
        val vm = Phase1ViewModel(
            repository = repo,
            syncDispatcher = testDispatcher,
            ioDispatcher = testDispatcher
        ).also { createdViewModels.add(it) }

        testDispatcher.scheduler.advanceTimeBy(Phase1ViewModel.SYNC_DEBOUNCE_MS + 100L)
        testDispatcher.scheduler.runCurrent()
        val baseline = groupsGetCount.get()

        repeat(8) {
            vm.syncWithBackend()
            testDispatcher.scheduler.advanceTimeBy(50L)
        }
        testDispatcher.scheduler.advanceTimeBy(Phase1ViewModel.SYNC_DEBOUNCE_MS + 100L)
        testDispatcher.scheduler.runCurrent()

        val afterBurst = groupsGetCount.get()
        assertEquals(
            "La ráfaga de syncWithBackend debe consolidarse en 1 solo GET /v1/groups",
            baseline + 1,
            afterBurst
        )
    }

    @Test
    fun `peticiones a v1 rides se ejecutan bajo demanda cuando corresponde`() = runTest(testDispatcher) {
        val apiClient = ClubApiClient(
            baseUrl = baseUrl,
            tokenStore = InMemoryTokenStore(),
            ioDispatcher = testDispatcher
        )
        assertEquals(0, ridesGetCount.get())

        val rosterRes = apiClient.fetchRideRoster("ride-42")
        val manifestRes = apiClient.fetchRideManifest("ride-42")

        assertTrue(rosterRes.isSuccess)
        assertTrue(manifestRes.isSuccess)
        assertEquals(2, ridesGetCount.get())
    }

    @Test
    fun `loadRideRoster hidrata currentRide en RideScheduleRepository cuando esta en null tras reinicio en frio`() = runTest(testDispatcher) {
        RideScheduleRepository.clearCurrentRide()
        RideScheduleRepository.setReturnPhase(false)

        val apiClient = ClubApiClient(
            baseUrl = baseUrl,
            tokenStore = InMemoryTokenStore(),
            ioDispatcher = testDispatcher
        )
        val dao = com.rutabikersync.app.core.clubroutes.InMemoryClubRouteDao()
        dao.upsertRoutes(
            listOf(
                ClubRouteEntity(
                    id = "route-manual-return",
                    groupId = "g1",
                    createdBy = "leader-1",
                    title = "Rodada Retorno Manual",
                    waypointsJson = """[{"lat":10.4806,"lon":-66.9036},{"lat":10.3500,"lon":-67.0500}]""",
                    startsAt = "2026-11-20T08:00:00Z",
                    status = "published",
                    outboundStartedAt = "2026-11-20T08:05:00Z",
                    destinationReachedAt = "2026-11-20T11:30:00Z",
                    returnStartedAt = "2026-11-20T14:00:00Z"
                )
            )
        )
        val clubRoutesRepo = com.rutabikersync.app.core.clubroutes.ClubRoutesRepository(
            api = apiClient,
            routeDao = dao,
            outboxDao = com.rutabikersync.app.core.clubroutes.InMemoryRsvpOutboxDao()
        )
        val repo = ClubRepository(apiClient = apiClient, clubRoutesOverride = clubRoutesRepo)
        val vm = Phase1ViewModel(
            repository = repo,
            syncDispatcher = testDispatcher,
            ioDispatcher = testDispatcher
        ).also { createdViewModels.add(it) }

        vm.loadRideRoster("route-manual-return")
        testDispatcher.scheduler.advanceUntilIdle()

        assertEquals("route-manual-return", RideScheduleRepository.currentRide.value?.clubRouteId)
        assertTrue(RideScheduleRepository.isReturnPhase.value)
        assertEquals(2, RideScheduleRepository.currentRide.value?.selectedRoute?.waypoints?.size)
    }

    @Test
    fun `loadUpcomingRideRoster no resucita rodada en retorno cuyo ultimo timestamp excede TTL de 12h`() = runTest(testDispatcher) {
        RideScheduleRepository.clearCurrentRide()
        RideScheduleRepository.setReturnPhase(false)

        val staleNow = java.time.Instant.now()
        val apiClient = ClubApiClient(
            baseUrl = baseUrl,
            tokenStore = InMemoryTokenStore(),
            ioDispatcher = testDispatcher
        )
        val dao = com.rutabikersync.app.core.clubroutes.InMemoryClubRouteDao()
        dao.upsertRoutes(
            listOf(
                ClubRouteEntity(
                    id = "route-stale-13h",
                    groupId = "g1",
                    createdBy = "leader-1",
                    title = "Rodada Abandonada 13h",
                    waypointsJson = """[{"lat":10.4806,"lon":-66.9036},{"lat":10.3500,"lon":-67.0500}]""",
                    startsAt = staleNow.minusSeconds(20 * 3600).toString(),
                    status = "published",
                    outboundStartedAt = staleNow.minusSeconds(19 * 3600).toString(),
                    destinationReachedAt = staleNow.minusSeconds(16 * 3600).toString(),
                    returnStartedAt = staleNow.minusSeconds(13 * 3600).toString(),
                    completedAt = null
                )
            )
        )
        val clubRoutesRepo = com.rutabikersync.app.core.clubroutes.ClubRoutesRepository(
            api = apiClient,
            routeDao = dao,
            outboxDao = com.rutabikersync.app.core.clubroutes.InMemoryRsvpOutboxDao()
        )
        val repo = ClubRepository(apiClient = apiClient, clubRoutesOverride = clubRoutesRepo)
        val vm = Phase1ViewModel(
            repository = repo,
            syncDispatcher = testDispatcher,
            ioDispatcher = testDispatcher
        ).also { createdViewModels.add(it) }

        vm.loadUpcomingRideRoster("g1")
        testDispatcher.scheduler.advanceUntilIdle()

        org.junit.Assert.assertNull(
            "Rodada con returnStartedAt hace 13h (>12h TTL) no debe hidratarse en currentRide",
            RideScheduleRepository.currentRide.value
        )
        org.junit.Assert.assertNull(
            "Rodada con returnStartedAt hace 13h (>12h TTL) no debe devolverse por nextRoute",
            ClubRsvpUi.nextRoute(dao.getRoutes("g1"), staleNow)
        )
    }

    @Test
    fun `loadRideRoster con completed_at no nulo y routeId coincidente limpia rideRoster, isReturnPhase y currentRide`() = runTest(testDispatcher) {
        RideScheduleRepository.clearCurrentRide()
        RideScheduleRepository.setReturnPhase(true)

        val apiClient = ClubApiClient(
            baseUrl = baseUrl,
            tokenStore = InMemoryTokenStore(),
            ioDispatcher = testDispatcher
        )
        val dao = com.rutabikersync.app.core.clubroutes.InMemoryClubRouteDao()
        val liveRoute = ClubRouteEntity(
            id = "route-completed-live",
            groupId = "g-complete",
            createdBy = "leader-1",
            title = "Rodada en Retorno",
            waypointsJson = """[{"lat":10.4806,"lon":-66.9036},{"lat":10.3500,"lon":-67.0500}]""",
            startsAt = "2026-12-08T06:05:00Z",
            status = "published",
            outboundStartedAt = "2026-12-08T06:10:00Z",
            destinationReachedAt = "2026-12-08T10:00:00Z",
            returnStartedAt = "2026-12-08T14:00:00Z"
        )
        dao.upsertRoutes(listOf(liveRoute))
        RideScheduleRepository.syncFromClubRoute(liveRoute)
        val clubRoutesRepo = com.rutabikersync.app.core.clubroutes.ClubRoutesRepository(
            api = apiClient,
            routeDao = dao,
            outboxDao = com.rutabikersync.app.core.clubroutes.InMemoryRsvpOutboxDao()
        )
        val repo = ClubRepository(apiClient = apiClient, clubRoutesOverride = clubRoutesRepo)
        val vm = Phase1ViewModel(
            repository = repo,
            syncDispatcher = testDispatcher,
            ioDispatcher = testDispatcher
        ).also { createdViewModels.add(it) }

        vm.loadRideRoster("route-completed-live")
        testDispatcher.scheduler.advanceUntilIdle()

        org.junit.Assert.assertNull("rideRoster debe limpiarse al recibir completed_at != null", vm.rideRoster.value)
        org.junit.Assert.assertNull("currentRide debe limpiarse cuando routeId coincide", RideScheduleRepository.currentRide.value)
        org.junit.Assert.assertFalse("isReturnPhase debe resetearse a false", RideScheduleRepository.isReturnPhase.value)
    }

    @Test
    fun `loadRideRoster con completed_at no nulo y routeId distinto NO limpia currentRide ni rideRoster activos`() = runTest(testDispatcher) {
        RideScheduleRepository.clearCurrentRide()
        RideScheduleRepository.setReturnPhase(true)

        val apiClient = ClubApiClient(
            baseUrl = baseUrl,
            tokenStore = InMemoryTokenStore(),
            ioDispatcher = testDispatcher
        )
        val dao = com.rutabikersync.app.core.clubroutes.InMemoryClubRouteDao()
        val otherActiveRoute = ClubRouteEntity(
            id = "route-manual-return",
            groupId = "g1",
            createdBy = "leader-1",
            title = "Otra Rodada Activa",
            waypointsJson = """[{"lat":10.4806,"lon":-66.9036},{"lat":10.3500,"lon":-67.0500}]""",
            startsAt = "2026-11-20T08:00:00Z",
            status = "published",
            outboundStartedAt = "2026-11-20T08:05:00Z",
            destinationReachedAt = "2026-11-20T11:30:00Z",
            returnStartedAt = "2026-11-20T14:00:00Z"
        )
        dao.upsertRoutes(listOf(otherActiveRoute))
        val clubRoutesRepo = com.rutabikersync.app.core.clubroutes.ClubRoutesRepository(
            api = apiClient,
            routeDao = dao,
            outboxDao = com.rutabikersync.app.core.clubroutes.InMemoryRsvpOutboxDao()
        )
        val repo = ClubRepository(apiClient = apiClient, clubRoutesOverride = clubRoutesRepo)
        val vm = Phase1ViewModel(
            repository = repo,
            syncDispatcher = testDispatcher,
            ioDispatcher = testDispatcher
        ).also { createdViewModels.add(it) }

        // Primero carga la rodada activa distinta
        vm.loadRideRoster("route-manual-return")
        testDispatcher.scheduler.advanceUntilIdle()
        assertEquals("route-manual-return", vm.rideRoster.value?.routeId)
        assertEquals("route-manual-return", RideScheduleRepository.currentRide.value?.clubRouteId)

        // Luego llega un roster completado de otro routeId: no debe borrar la activa
        vm.loadRideRoster("route-completed-live")
        testDispatcher.scheduler.advanceUntilIdle()

        assertEquals("route-manual-return", vm.rideRoster.value?.routeId)
        assertEquals("route-manual-return", RideScheduleRepository.currentRide.value?.clubRouteId)
        assertTrue(RideScheduleRepository.isReturnPhase.value)
    }

    @Test
    fun `completeRide tras Applied no re-dispara loadRideRoster y limpia rideRoster y currentRide al instante`() = runTest(testDispatcher) {
        RideScheduleRepository.clearCurrentRide()
        RideScheduleRepository.setReturnPhase(true)

        val apiClient = ClubApiClient(
            baseUrl = baseUrl,
            tokenStore = InMemoryTokenStore(),
            ioDispatcher = testDispatcher
        )
        val dao = com.rutabikersync.app.core.clubroutes.InMemoryClubRouteDao()
        val liveRoute = ClubRouteEntity(
            id = "route-completed-live",
            groupId = "g-complete",
            createdBy = "leader-1",
            title = "Rodada a Finalizar",
            waypointsJson = """[{"lat":10.4806,"lon":-66.9036},{"lat":10.3500,"lon":-67.0500}]""",
            startsAt = "2026-12-08T06:05:00Z",
            status = "published",
            outboundStartedAt = "2026-12-08T06:10:00Z",
            destinationReachedAt = "2026-12-08T10:00:00Z",
            returnStartedAt = "2026-12-08T14:00:00Z"
        )
        dao.upsertRoutes(listOf(liveRoute))
        RideScheduleRepository.syncFromClubRoute(liveRoute)
        val clubRoutesRepo = com.rutabikersync.app.core.clubroutes.ClubRoutesRepository(
            api = apiClient,
            routeDao = dao,
            outboxDao = com.rutabikersync.app.core.clubroutes.InMemoryRsvpOutboxDao(),
            lifecycleDao = com.rutabikersync.app.core.clubroutes.InMemoryRideLifecycleOutboxDao()
        )
        val repo = ClubRepository(apiClient = apiClient, clubRoutesOverride = clubRoutesRepo)
        val vm = Phase1ViewModel(
            repository = repo,
            syncDispatcher = testDispatcher,
            ioDispatcher = testDispatcher
        ).also { createdViewModels.add(it) }

        var callbackInvoked = false
        vm.completeRide("route-completed-live", groupId = "g-complete") { callbackInvoked = true }
        testDispatcher.scheduler.advanceUntilIdle()

        assertTrue("Debe invocar onCompleted tras Applied", callbackInvoked)
        assertEquals("completeRide no debe re-disparar GET /roster sobre la ruta cerrada", 0, completedRouteRosterGets.get())
        org.junit.Assert.assertNull("rideRoster debe quedar null tras Finalizar", vm.rideRoster.value)
        org.junit.Assert.assertNull("currentRide debe quedar null tras Finalizar", RideScheduleRepository.currentRide.value)
        org.junit.Assert.assertFalse("isReturnPhase debe quedar false tras Finalizar", RideScheduleRepository.isReturnPhase.value)
    }
}
