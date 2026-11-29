package com.rutabikersync.app.core.clubroutes

import com.rutabikersync.app.core.network.ClubApiClient
import com.rutabikersync.app.core.network.TokenCipherStore
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * La segunda carga y las recaídas de red se sirven desde Room. La caché nunca
 * debe inventar participantes: si no se sincronizó esa rodada, no hay roster.
 */
class RideRosterCacheTest {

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

    private fun repository(dao: InMemoryClubRouteDao) = ClubRoutesRepository(
        api = ClubApiClient(tokenStore = InMemoryTokenStore()),
        routeDao = dao,
        outboxDao = InMemoryRsvpOutboxDao()
    )

    private fun participant(routeId: String, userId: String, name: String? = null) =
        RideRosterCacheEntity(
            routeId = routeId,
            userId = userId,
            displayName = name,
            status = "confirmed",
            fetchedAt = 1_700_000_000_000L
        )

    @Test
    fun `sin sincronizacion previa no se inventa un roster`() = runTest {
        val repo = repository(InMemoryClubRouteDao())

        assertNull(repo.cachedRideRoster("ruta-sin-sincronizar"))
    }

    @Test
    fun `el roster cacheado conserva fases y solo nombres reales`() = runTest {
        val dao = InMemoryClubRouteDao()
        dao.upsertRouteState(
            RideRouteStateEntity(
                routeId = "ruta-1",
                startsAt = "2026-11-29T08:00:00Z",
                outboundStartedAt = "2026-11-29T08:05:00Z",
                returnStartedAt = null
            )
        )
        dao.upsertRosterParticipants(
            listOf(
                participant("ruta-1", "u-1", "María Real"),
                participant("ruta-1", "u-2") // el backend no envió displayName
            )
        )
        val repo = repository(dao)

        val cached = repo.cachedRideRoster("ruta-1")

        assertEquals("2026-11-29T08:05:00Z", cached?.outboundStartedAt)
        assertNull(cached?.returnStartedAt)
        assertEquals("María Real", cached?.participants?.first { it.userId == "u-1" }?.displayName)
        assertNull(dao.getRosterParticipants("ruta-1").first { it.userId == "u-2" }.displayName)
        assertNull(cached?.participants?.first { it.userId == "u-2" }?.clubRole)
    }

    @Test
    fun `purga por rodada no afecta a las demas`() = runTest {
        val dao = InMemoryClubRouteDao()
        dao.upsertRosterParticipants(
            listOf(participant("ruta-1", "u-1"), participant("ruta-2", "u-2"))
        )

        dao.deleteRosterForRoute("ruta-1")

        assertEquals(emptyList<String>(), dao.getRosterParticipants("ruta-1").map { it.userId })
        assertEquals(listOf("u-2"), dao.getRosterParticipants("ruta-2").map { it.userId })
    }

    @Test
    fun `las rutas persistidas se leen sin red`() = runTest {
        val dao = InMemoryClubRouteDao()
        val route = ClubRouteEntity(
            id = "ruta-1",
            groupId = "club-1",
            createdBy = "leader",
            title = "Rodada real",
            startsAt = "2026-11-29T08:00:00Z"
        )
        dao.upsertRoutes(listOf(route))
        val repo = repository(dao)

        assertEquals(listOf("ruta-1"), repo.cachedRoutes("club-1").map { it.id })
    }
}
