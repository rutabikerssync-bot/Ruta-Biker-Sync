package com.rutabikersync.app.feature.auth

import com.rutabikersync.app.core.network.ClubApiClient
import org.junit.Assert.assertEquals
import org.junit.Test

class SessionStartupPolicyTest {

    @Test
    fun `T1 accessToken en memoria procede online sin reauth ni logout`() {
        val action = resolveStartupSessionAction(
            hasAccessToken = true,
            silentReauthSucceeded = false,
            hasRefreshTokenAfterAttempt = true
        )

        assertEquals(StartupSessionAction.PROCEED_ONLINE, action)
    }

    @Test
    fun `T2 accessToken vacio con silentReauth exitoso procede online`() {
        val action = resolveStartupSessionAction(
            hasAccessToken = false,
            silentReauthSucceeded = true,
            hasRefreshTokenAfterAttempt = true
        )

        assertEquals(StartupSessionAction.PROCEED_ONLINE, action)
    }

    @Test
    fun `T3 fallo de red o timeout con refreshToken intacto mantiene sesion offline sin logout`() {
        val action = resolveStartupSessionAction(
            hasAccessToken = false,
            silentReauthSucceeded = false,
            hasRefreshTokenAfterAttempt = true
        )

        assertEquals(StartupSessionAction.PROCEED_OFFLINE_KEEP_SESSION, action)
    }

    @Test
    fun `T4 sin accessToken ni refreshToken tras intento ejecuta logout`() {
        val action = resolveStartupSessionAction(
            hasAccessToken = false,
            silentReauthSucceeded = false,
            hasRefreshTokenAfterAttempt = false
        )

        assertEquals(StartupSessionAction.LOGOUT, action)
    }

    @Test
    fun `T5 endpoints de auth usan connect 10s y read 30s para tolerar cold starts`() {
        assertEquals(10_000 to 30_000, ClubApiClient.resolveTimeoutsMs("/v1/auth/refresh"))
        assertEquals(10_000 to 30_000, ClubApiClient.resolveTimeoutsMs("/v1/auth/google"))
        assertEquals(10_000 to 30_000, ClubApiClient.resolveTimeoutsMs("/v1/auth/login"))
    }

    @Test
    fun `T6 endpoints no auth usan connect 10s y read 15s`() {
        assertEquals(10_000 to 15_000, ClubApiClient.resolveTimeoutsMs("/v1/users/me/garage"))
        assertEquals(10_000 to 15_000, ClubApiClient.resolveTimeoutsMs("/health"))
    }
}
