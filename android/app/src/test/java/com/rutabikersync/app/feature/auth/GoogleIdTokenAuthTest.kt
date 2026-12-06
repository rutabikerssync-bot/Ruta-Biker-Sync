package com.rutabikersync.app.feature.auth

import android.app.Application
import androidx.lifecycle.viewModelScope
import com.rutabikersync.app.core.network.ClubApiClient
import com.rutabikersync.app.core.network.TokenCipherStore
import com.rutabikersync.app.feature.groups.AccountType
import com.rutabikersync.app.testing.MainDispatcherRule
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import java.util.concurrent.atomic.AtomicBoolean

@OptIn(ExperimentalCoroutinesApi::class)
class GoogleIdTokenAuthTest {

    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    private class InMemoryTokenStore(
        initialRefresh: String? = null
    ) : TokenCipherStore {
        override val isUsingHardwareAndroidKeystore: Boolean = false
        override val requiresRelogin: Boolean = false
        private var token: String? = initialRefresh

        override fun saveRefreshToken(refreshToken: String) {
            token = refreshToken
        }

        override fun loadRefreshToken(): String? = token

        override fun clear() {
            token = null
        }
    }

    @Test
    fun `T1 loginWithGoogle envia POST v1 auth google con campos explicitos y guarda tokens`() = runTest {
        var capturedMethod: String? = null
        var capturedPath: String? = null
        var capturedBody: JsonObject? = null
        val store = InMemoryTokenStore()
        val client = ClubApiClient(
            baseUrl = "http://127.0.0.1:1",
            tokenStore = store,
            ioDispatcher = mainDispatcherRule.testDispatcher,
            requestExecutorOverride = { method, path, body ->
                capturedMethod = method
                capturedPath = path
                capturedBody = body
                Result.success(
                    ClubApiClient.ApiResponse(
                        200,
                        buildJsonObject {
                            put("token", "11111111-1111-4111-8111-111111111111")
                            put("accessToken", "at-google-fresh-1")
                            put("refreshToken", "rt-google-fresh-1")
                            putJsonObject("user") {
                                put("id", "11111111-1111-4111-8111-111111111111")
                                put("email", "rider@gmail.com")
                            }
                        }
                    )
                )
            }
        )

        val res = client.loginWithGoogle(
            idToken = "google-id-token-valid-0123456789",
            countryCode = "VE",
            acceptedTermsAndConvivencia = true,
            isAdultConfirmed = true,
            policyVersion = "2026-01"
        )

        assertTrue(res.getOrNull()?.isSuccess == true)
        assertEquals("POST", capturedMethod)
        assertEquals("/v1/auth/google", capturedPath)
        assertEquals("google-id-token-valid-0123456789", capturedBody?.get("idToken")?.jsonPrimitive?.contentOrNull)
        assertEquals("VE", capturedBody?.get("countryCode")?.jsonPrimitive?.contentOrNull)
        assertEquals(true, capturedBody?.get("acceptedTermsAndConvivencia")?.jsonPrimitive?.booleanOrNull)
        assertEquals(true, capturedBody?.get("isAdultConfirmed")?.jsonPrimitive?.booleanOrNull)
        assertEquals("2026-01", capturedBody?.get("policyVersion")?.jsonPrimitive?.contentOrNull)
        assertEquals("at-google-fresh-1", client.accessToken)
        assertEquals("rt-google-fresh-1", client.refreshToken)
        assertEquals("11111111-1111-4111-8111-111111111111", client.currentUserId)
    }

    @Test
    fun `T2 attemptSilentReauth ante 401 en refresh limpia tokens invoca onSessionExpired y nunca llama a login`() = runTest {
        val calledPaths = mutableListOf<String>()
        val expiredTriggered = AtomicBoolean(false)
        val store = InMemoryTokenStore(initialRefresh = "rt-old")
        val client = ClubApiClient(
            baseUrl = "http://127.0.0.1:1",
            tokenStore = store,
            ioDispatcher = mainDispatcherRule.testDispatcher,
            requestExecutorOverride = { _, path, _ ->
                calledPaths.add(path)
                Result.success(ClubApiClient.ApiResponse(401, buildJsonObject { put("error", "INVALID_REFRESH_TOKEN") }))
            }
        )
        client.accessToken = "at-old"
        client.onSessionExpired = { expiredTriggered.set(true) }

        val ok = client.attemptSilentReauth(failedAccessToken = "at-old")

        assertFalse(ok)
        assertTrue("onSessionExpired debe invocarse ante 401 en refresh", expiredTriggered.get())
        assertNull("accessToken debe limpiarse tras 401 en refresh", client.accessToken)
        assertNull("refreshToken debe limpiarse tras 401 en refresh", client.refreshToken)
        assertEquals(listOf("/v1/auth/refresh"), calledPaths)
        assertFalse("Nunca debe llamar a /v1/auth/login", calledPaths.contains("/v1/auth/login"))
    }

    @Test
    fun `T3 attemptSilentReauth sin refreshToken devuelve false sin llamar a login`() = runTest {
        val calledPaths = mutableListOf<String>()
        val store = InMemoryTokenStore(initialRefresh = null)
        val client = ClubApiClient(
            baseUrl = "http://127.0.0.1:1",
            tokenStore = store,
            ioDispatcher = mainDispatcherRule.testDispatcher,
            requestExecutorOverride = { _, path, _ ->
                calledPaths.add(path)
                Result.success(ClubApiClient.ApiResponse(200, null))
            }
        )

        val ok = client.attemptSilentReauth()

        assertFalse(ok)
        assertTrue("No debe hacer ninguna llamada de red sin refreshToken", calledPaths.isEmpty())
    }

    @Test
    fun `T4 AuthViewModel onGoogleLoginSuccess con 200 transiciona a Ready y limpia authError`() = runTest(mainDispatcherRule.testDispatcher) {
        val fakeRepo = FakeProfileRepository()
        fakeRepo.saveUserProfile(
            UserProfile(
                uid = "22222222-2222-4222-8222-222222222222",
                email = "capitan@gmail.com",
                photoUrl = null,
                aliasBiker = "Capitán",
                motorcycleModel = "BMW GS",
                pinColorHex = UserProfile.ALLOWED_PIN_COLORS.first(),
                emergencyContactName = "Ana",
                emergencyContactPhone = "+584121234567",
                bloodType = BloodType.O_POS
            )
        )
        fakeRepo.saveUserRole(AccountType.LEADER)

        val apiClient = ClubApiClient(
            baseUrl = "http://127.0.0.1:1",
            tokenStore = InMemoryTokenStore(),
            ioDispatcher = mainDispatcherRule.testDispatcher,
            requestExecutorOverride = { _, path, _ ->
                assertEquals("/v1/auth/google", path)
                Result.success(
                    ClubApiClient.ApiResponse(
                        200,
                        buildJsonObject {
                            put("accessToken", "at-valid")
                            put("refreshToken", "rt-valid")
                            putJsonObject("user") {
                                put("id", "22222222-2222-4222-8222-222222222222")
                                put("email", "capitan@gmail.com")
                            }
                        }
                    )
                )
            }
        )

        val vm = AuthViewModel(
            application = Application(),
            repository = fakeRepo,
            ioDispatcher = mainDispatcherRule.testDispatcher,
            onReadySideEffect = {},
            apiClientProvider = { apiClient }
        )
        try {
            vm.onGoogleLoginSuccess(
                idToken = "valid-google-token-0123456789",
                uid = "google-capitan@gmail.com",
                email = "capitan@gmail.com",
                displayName = "Capitán",
                photoUrl = null,
                countryCode = "VE"
            )
            advanceUntilIdle()

            assertTrue("Debe transicionar a Ready", vm.authState.value is AuthState.Ready)
            assertNull("authError debe quedar limpio tras éxito", vm.authError.value)
            assertFalse("isAuthenticating debe volver a false", vm.isAuthenticating.value)
        } finally {
            vm.viewModelScope.cancel()
        }
    }

    @Test
    fun `T5a AuthViewModel onGoogleLoginSuccess con 401 permanece en NotAuthenticated con error`() = runTest(mainDispatcherRule.testDispatcher) {
        val fakeRepo = FakeProfileRepository()
        val apiClient = ClubApiClient(
            baseUrl = "http://127.0.0.1:1",
            tokenStore = InMemoryTokenStore(),
            ioDispatcher = mainDispatcherRule.testDispatcher,
            requestExecutorOverride = { _, _, _ ->
                Result.success(ClubApiClient.ApiResponse(401, buildJsonObject { put("error", "INVALID_GOOGLE_TOKEN") }))
            }
        )

        val vm = AuthViewModel(
            application = Application(),
            repository = fakeRepo,
            ioDispatcher = mainDispatcherRule.testDispatcher,
            onReadySideEffect = {},
            apiClientProvider = { apiClient }
        )
        try {
            vm.onGoogleLoginSuccess(
                idToken = "invalid-google-token-0123456789",
                uid = "google-rider@gmail.com",
                email = "rider@gmail.com",
                displayName = "Rider",
                photoUrl = null,
                countryCode = "VE"
            )
            advanceUntilIdle()

            assertEquals(AuthState.NotAuthenticated, vm.authState.value)
            assertNotNull("Debe exponer mensaje de error ante 401", vm.authError.value)
            assertTrue(vm.authError.value!!.contains("Google", ignoreCase = true))
            assertFalse(fakeRepo.isAuthenticated())
        } finally {
            vm.viewModelScope.cancel()
        }
    }

    @Test
    fun `T5b AuthViewModel onGoogleLoginSuccess con 503 permanece en NotAuthenticated con error`() = runTest(mainDispatcherRule.testDispatcher) {
        val fakeRepo = FakeProfileRepository()
        val apiClient = ClubApiClient(
            baseUrl = "http://127.0.0.1:1",
            tokenStore = InMemoryTokenStore(),
            ioDispatcher = mainDispatcherRule.testDispatcher,
            requestExecutorOverride = { _, _, _ ->
                Result.success(ClubApiClient.ApiResponse(503, buildJsonObject { put("error", "GOOGLE_AUTH_NOT_CONFIGURED") }))
            }
        )

        val vm = AuthViewModel(
            application = Application(),
            repository = fakeRepo,
            ioDispatcher = mainDispatcherRule.testDispatcher,
            onReadySideEffect = {},
            apiClientProvider = { apiClient }
        )
        try {
            vm.onGoogleLoginSuccess(
                idToken = "valid-shape-token-0123456789",
                uid = "google-rider@gmail.com",
                email = "rider@gmail.com",
                displayName = "Rider",
                photoUrl = null,
                countryCode = "VE"
            )
            advanceUntilIdle()

            assertEquals(AuthState.NotAuthenticated, vm.authState.value)
            assertNotNull("Debe exponer mensaje de error ante 503", vm.authError.value)
            assertTrue(vm.authError.value!!.contains("disponible", ignoreCase = true))
            assertFalse(fakeRepo.isAuthenticated())
        } finally {
            vm.viewModelScope.cancel()
        }
    }
}
