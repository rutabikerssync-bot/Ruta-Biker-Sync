package com.rutabikersync.app.core.clubroutes

import com.rutabikersync.app.core.network.ClubApiClient
import com.rutabikersync.app.core.network.TokenCipherStore
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketException
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

class ClubRoutesRepositoryTest {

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

    private lateinit var serverSocket: ServerSocket
    private lateinit var serverThread: Thread
    private val running = AtomicBoolean(true)
    private lateinit var baseUrl: String
    @Volatile
    private var routesJsonResponse: String = """{"groupId":"g1","routes":[]}"""

    @Before
    fun setUp() {
        running.set(true)
        serverSocket = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
        baseUrl = "http://127.0.0.1:${serverSocket.localPort}"
        serverThread = thread(isDaemon = true, name = "club-routes-repo-test-stub") {
            while (running.get()) {
                try {
                    val socket = serverSocket.accept()
                    socket.use { s ->
                        val reader = BufferedReader(InputStreamReader(s.getInputStream()))
                        reader.readLine() ?: return@use
                        while (true) {
                            val line = reader.readLine() ?: break
                            if (line.isEmpty()) break
                        }
                        val bodyBytes = routesJsonResponse.toByteArray(Charsets.UTF_8)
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
        running.set(false)
        runCatching { serverSocket.close() }
        runCatching { serverThread.join(1_000) }
    }

    @Test
    fun `loadRoutes parsea y persiste los 4 timestamps de ciclo de vida desde el backend`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        routesJsonResponse = """
            {
              "groupId": "g1",
              "routes": [
                {
                  "id": "route-return-1",
                  "group_id": "g1",
                  "created_by": "leader-1",
                  "title": "Rodada El Jarillo",
                  "starts_at": "2026-11-20T08:00:00.000Z",
                  "status": "published",
                  "outbound_started_at": "2026-11-20T08:05:00.000Z",
                  "destination_reached_at": "2026-11-20T11:30:00.000Z",
                  "return_started_at": "2026-11-20T14:00:00.000Z",
                  "completed_at": null
                }
              ]
            }
        """.trimIndent()

        val dao = InMemoryClubRouteDao()
        val api = ClubApiClient(baseUrl = baseUrl, tokenStore = InMemoryTokenStore(), ioDispatcher = dispatcher)
        val repo = ClubRoutesRepository(api = api, routeDao = dao, outboxDao = InMemoryRsvpOutboxDao())

        val loaded = repo.loadRoutes("g1")
        assertEquals(1, loaded.size)
        val route = loaded.single()
        assertEquals("2026-11-20T08:05:00.000Z", route.outboundStartedAt)
        assertEquals("2026-11-20T11:30:00.000Z", route.destinationReachedAt)
        assertEquals("2026-11-20T14:00:00.000Z", route.returnStartedAt)
        assertNull(route.completedAt)
    }

    @Test
    fun `getNextRoute delega en ClubRsvpUi y recupera rodada en retorno con startsAt pasado`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val now = java.time.Instant.now()
        val dao = InMemoryClubRouteDao()
        dao.upsertRoutes(
            listOf(
                ClubRouteEntity(
                    id = "route-returning",
                    groupId = "g1",
                    createdBy = "leader-1",
                    title = "Retorno activo",
                    startsAt = now.minusSeconds(5 * 3600).toString(),
                    status = "published",
                    outboundStartedAt = now.minusSeconds(4 * 3600).toString(),
                    destinationReachedAt = now.minusSeconds(2 * 3600).toString(),
                    returnStartedAt = now.minusSeconds(3600).toString(),
                    completedAt = null
                )
            )
        )
        val api = ClubApiClient(baseUrl = baseUrl, tokenStore = InMemoryTokenStore(), ioDispatcher = dispatcher)
        val repo = ClubRoutesRepository(api = api, routeDao = dao, outboxDao = InMemoryRsvpOutboxDao())

        val next = repo.getNextRoute("g1")
        assertNotNull("Debe recuperar la rodada en retorno aunque startsAt esté en el pasado", next)
        assertEquals("route-returning", next?.id)
    }

    @Test
    fun `loadRoutes no persiste el string literal null cuando el backend devuelve JsonNull en campos opcionales`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        routesJsonResponse = """
            {
              "groupId": "g1",
              "routes": [
                {
                  "id": "route-null-fields",
                  "group_id": "g1",
                  "created_by": "leader-1",
                  "title": "Rodada Sin Opcionales",
                  "description": null,
                  "route_ref": null,
                  "waypoints_json": null,
                  "starts_at": null,
                  "ends_at": null,
                  "status": "published",
                  "created_at": null,
                  "updated_at": null,
                  "is_public": false,
                  "public_slug": null,
                  "outbound_started_at": null,
                  "destination_reached_at": null,
                  "return_started_at": null,
                  "completed_at": null
                }
              ]
            }
        """.trimIndent()

        val dao = InMemoryClubRouteDao()
        val api = ClubApiClient(baseUrl = baseUrl, tokenStore = InMemoryTokenStore(), ioDispatcher = dispatcher)
        val repo = ClubRoutesRepository(api = api, routeDao = dao, outboxDao = InMemoryRsvpOutboxDao())

        val loaded = repo.loadRoutes("g1")
        assertEquals(1, loaded.size)
        val route = loaded.single()
        assertNull("description no debe guardar 'null' literal", route.description)
        assertNull("routeRef no debe guardar 'null' literal", route.routeRef)
        assertNull("waypointsJson no debe guardar 'null' literal", route.waypointsJson)
        assertNull("startsAt no debe guardar 'null' literal", route.startsAt)
        assertNull("endsAt no debe guardar 'null' literal", route.endsAt)
        assertNull("createdAt no debe guardar 'null' literal", route.createdAt)
        assertNull("updatedAt no debe guardar 'null' literal", route.updatedAt)
        assertNull("publicSlug no debe guardar 'null' literal", route.publicSlug)
        assertNull("outboundStartedAt debe ser null", route.outboundStartedAt)
        assertNull("destinationReachedAt debe ser null", route.destinationReachedAt)
        assertNull("returnStartedAt debe ser null", route.returnStartedAt)
        assertNull("completedAt debe ser null", route.completedAt)
    }
}
