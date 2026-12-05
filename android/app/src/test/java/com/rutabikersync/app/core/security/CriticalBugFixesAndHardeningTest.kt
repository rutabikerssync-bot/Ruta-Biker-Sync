package com.rutabikersync.app.core.security

import android.app.Application
import androidx.lifecycle.viewModelScope
import com.rutabikersync.app.core.clubroutes.ClubRouteEntity
import com.rutabikersync.app.core.clubroutes.ClubRoutesRepository
import com.rutabikersync.app.core.clubroutes.InMemoryClubRouteDao
import com.rutabikersync.app.core.clubroutes.InMemoryRsvpOutboxDao
import com.rutabikersync.app.core.clubroutes.RsvpEntity
import com.rutabikersync.app.core.clubroutes.RsvpSummaryEntity
import com.rutabikersync.app.core.mesh.sos.Ed25519SosCrypto
import com.rutabikersync.app.core.network.ClubApiClient
import com.rutabikersync.app.core.network.TokenCipherStore
import com.rutabikersync.app.core.transport.BleFragmentationCodec
import com.rutabikersync.app.feature.auth.AuthState
import com.rutabikersync.app.feature.auth.AuthViewModel
import com.rutabikersync.app.feature.auth.FakeProfileRepository
import com.rutabikersync.app.feature.auth.QaDebugLoginParser
import com.rutabikersync.app.feature.groups.AccountType
import com.rutabikersync.app.feature.routes.LatLngPoint
import com.rutabikersync.app.feature.routes.RoadGeometryCleaner
import com.rutabikersync.app.testing.MainDispatcherRule
import com.rutabikersync.app.testing.SingletonResetRule
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

@OptIn(ExperimentalCoroutinesApi::class)
class CriticalBugFixesAndHardeningTest {

    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    @get:Rule
    val singletonResetRule = SingletonResetRule()

    private class InMemoryTokenStore(initialRefresh: String? = null) : TokenCipherStore {
        override val isUsingHardwareAndroidKeystore: Boolean = false
        override val requiresRelogin: Boolean = false
        @Volatile private var token: String? = initialRefresh
        override fun saveRefreshToken(refreshToken: String) { token = refreshToken }
        override fun loadRefreshToken(): String? = token
        override fun clear() { token = null }
    }

    @Test
    fun `RoadRoutingEngine chaikinSmooth preserves longitude coordinates without latitude mixing`() {
        // Points along a gentle curve in western hemisphere (negative longitudes ~ -67.0, positive latitudes ~ 10.4)
        val input = listOf(
            LatLngPoint(10.4000, -67.0000),
            LatLngPoint(10.4100, -67.0100),
            LatLngPoint(10.4200, -67.0150),
            LatLngPoint(10.4300, -67.0200)
        )
        val smoothed = RoadGeometryCleaner.chaikinSmooth(input, iterations = 1)
        assertTrue("Smoothed route must contain interpolated points", smoothed.size > input.size)
        for (pt in smoothed) {
            assertTrue("Latitude out of bounds: ${pt.latitude}", pt.latitude in 10.39..10.44)
            assertTrue(
                "Longitude corrupted by latitude mixing: ${pt.longitude}",
                pt.longitude in -67.03..-66.99
            )
        }
    }

    @Test
    fun `BleFragmentationCodec Reassembler caps sessions at MAX_SESSIONS and prevents duplicate final emission`() {
        val reassembler = BleFragmentationCodec.Reassembler()
        val payload = ByteArray(48) { (it + 1).toByte() }

        // Flood 300 incomplete sessions to test DoS memory cap
        for (sessionId in 1..300) {
            val frames = BleFragmentationCodec.fragment(payload, sessionId)
            reassembler.feed(frames[0], nowMs = 1_000L + sessionId)
        }
        assertTrue(
            "Active sessions must never exceed MAX_SESSIONS (${BleFragmentationCodec.MAX_SESSIONS}), got ${reassembler.activeSessionCount}",
            reassembler.activeSessionCount <= BleFragmentationCodec.MAX_SESSIONS
        )

        // Concurrent final-chunk delivery must emit the reassembled payload AT MOST ONCE
        val freshReassembler = BleFragmentationCodec.Reassembler()
        val frames = BleFragmentationCodec.fragment(payload, sessionId = 777)
        for (i in 0 until frames.lastIndex) {
            freshReassembler.feed(frames[i], nowMs = 2_000L)
        }
        val threads = 8
        val pool = Executors.newFixedThreadPool(threads)
        try {
            val ready = CountDownLatch(threads)
            val start = CountDownLatch(1)
            val tasks = (0 until threads).map {
                Callable<ByteArray?> {
                    ready.countDown()
                    start.await()
                    freshReassembler.feed(frames.last(), nowMs = 2_001L)
                }
            }
            val futures = tasks.map { pool.submit(it) }
            ready.await()
            start.countDown()
            val emitted = futures.mapNotNull { it.get() }
            assertEquals("Concurrent final chunks must emit exactly once", 1, emitted.size)
            assertTrue(payload.contentEquals(emitted.single()))
        } finally {
            pool.shutdownNow()
        }
    }

    @Test
    fun `Ed25519SosCrypto Tink implementation is cross-compatible with JVM JCA Ed25519`() {
        val crypto = Ed25519SosCrypto(context = null)
        val tinkPair = crypto.getOrCreateLocalKeyPair()
        val message = "RBS-SOS-CROSS-COMPAT-PAYLOAD".toByteArray(Charsets.UTF_8)

        // 1. Tink signs -> Tink verifies AND JVM JCA verifies
        val tinkSig = crypto.sign(message, tinkPair.private)
        assertEquals(64, tinkSig.size)
        assertTrue("Tink must verify its own signature", crypto.verify(message, tinkSig, tinkPair.public))

        val spkiDer = tinkPair.public.encoded
        assertEquals("SPKI DER must be 44 bytes", 44, spkiDer.size)
        val raw32 = Ed25519SosCrypto.exportRawPublicKey(tinkPair.public)
        assertEquals(32, raw32.size)

        val jcaPubFromTink = KeyFactory.getInstance("Ed25519").generatePublic(X509EncodedKeySpec(spkiDer))
        val jcaVerifier = Signature.getInstance("Ed25519").apply {
            initVerify(jcaPubFromTink)
            update(message)
        }
        assertTrue("JVM JCA / Node-compatible verifier must accept Tink signature", jcaVerifier.verify(tinkSig))

        // 2. JVM JCA signs -> Tink verifies
        val jcaPair = KeyPairGenerator.getInstance("Ed25519").generateKeyPair()
        val jcaSig = Signature.getInstance("Ed25519").apply {
            initSign(jcaPair.private)
            update(message)
        }.sign()
        val tinkImportedPub = Ed25519SosCrypto.importPublicKeySpkiDer(jcaPair.public.encoded)
        assertTrue("Tink must verify JCA/Node Ed25519 signature", crypto.verify(message, jcaSig, tinkImportedPub))
        assertFalse("Tampered message must fail verification", crypto.verify(message + 0x01, jcaSig, tinkImportedPub))
    }

    @Test
    fun `ClubApiClient attemptSilentReauth uses single-flight Mutex to prevent refresh stampede`() = runTest {
        val refreshCalls = AtomicInteger(0)
        val store = InMemoryTokenStore(initialRefresh = "rt-initial")
        val client = ClubApiClient(
            baseUrl = "http://127.0.0.1:1",
            tokenStore = store,
            ioDispatcher = mainDispatcherRule.testDispatcher,
            requestExecutorOverride = { _, path, _ ->
                if (path == "/v1/auth/refresh") {
                    refreshCalls.incrementAndGet()
                    delay(20)
                    Result.success(
                        ClubApiClient.ApiResponse(
                            200,
                            buildJsonObject {
                                put("accessToken", "at-fresh-2")
                                put("refreshToken", "rt-fresh-2")
                            }
                        )
                    )
                } else {
                    Result.success(ClubApiClient.ApiResponse(200, null))
                }
            }
        )
        client.accessToken = "at-expired-1"

        val results = (1..10).map {
            async { client.attemptSilentReauth(failedAccessToken = "at-expired-1") }
        }.awaitAll()

        assertTrue("All callers should succeed", results.all { it })
        assertEquals("Single-flight Mutex must coalesce concurrent refreshes to 1 call", 1, refreshCalls.get())
        assertEquals("at-fresh-2", client.accessToken)
    }

    @Test
    fun `QaDebugLoginParser parses deep link parameters and transitions AuthViewModel to Ready`() {
        val leaderReq = QaDebugLoginParser.parse(aliasParam = "HalconQA", emailParam = "halcon@qa.local", roleParam = "leader")
        assertEquals("HalconQA", leaderReq.alias)
        assertEquals("halcon@qa.local", leaderReq.email)
        assertEquals(AccountType.LEADER, leaderReq.role)

        val riderReq = QaDebugLoginParser.parse(aliasParam = null, emailParam = null, roleParam = "rider")
        assertEquals(QaDebugLoginParser.DEFAULT_QA_ALIAS, riderReq.alias)
        assertEquals(QaDebugLoginParser.DEFAULT_QA_EMAIL, riderReq.email)
        assertEquals(AccountType.MEMBER, riderReq.role)

        val fakeRepo = FakeProfileRepository()
        QaDebugLoginParser.applyToRepository(fakeRepo, leaderReq)

        val vm = AuthViewModel(
            application = Application(),
            repository = fakeRepo,
            ioDispatcher = mainDispatcherRule.testDispatcher,
            onReadySideEffect = {},
            apiClientProvider = {
                ClubApiClient(
                    baseUrl = "http://127.0.0.1:1",
                    tokenStore = InMemoryTokenStore(),
                    ioDispatcher = mainDispatcherRule.testDispatcher,
                    requestExecutorOverride = { _, _, _ -> Result.success(ClubApiClient.ApiResponse(200, null)) }
                )
            }
        )
        try {
            val state = vm.authState.value
            assertTrue("Expected AuthState.Ready, got $state", state is AuthState.Ready)
            val ready = state as AuthState.Ready
            assertEquals("HalconQA", ready.profile.aliasBiker)
            assertEquals(AccountType.LEADER, ready.role)
        } finally {
            vm.viewModelScope.cancel()
        }
    }

    @Test
    fun `ClubRoutesRepository cachedRsvpsBatch loads multiple routes in one batch`() = runTest {
        val dao = InMemoryClubRouteDao()
        val outbox = InMemoryRsvpOutboxDao()
        val api = ClubApiClient(
            baseUrl = "http://127.0.0.1:1",
            tokenStore = InMemoryTokenStore(),
            ioDispatcher = mainDispatcherRule.testDispatcher,
            requestExecutorOverride = { _, _, _ -> Result.success(ClubApiClient.ApiResponse(503, null)) }
        )
        val repo = ClubRoutesRepository(api = api, routeDao = dao, outboxDao = outbox)

        dao.replaceGroupRoutes(
            "g-1",
            listOf(
                ClubRouteEntity(id = "r-1", groupId = "g-1", createdBy = "u-1", title = "Ruta 1"),
                ClubRouteEntity(id = "r-2", groupId = "g-1", createdBy = "u-1", title = "Ruta 2")
            )
        )
        dao.insertRsvps(
            listOf(
                RsvpEntity(routeId = "r-1", userId = "u-1", status = "confirmed"),
                RsvpEntity(routeId = "r-2", userId = "u-1", status = "en_route")
            )
        )
        dao.upsertSummary(RsvpSummaryEntity(routeId = "r-1", scope = "member", confirmed = 5, enRoute = 0, home = 0, noGo = 0, total = 5))
        dao.upsertSummary(RsvpSummaryEntity(routeId = "r-2", scope = "member", confirmed = 3, enRoute = 1, home = 0, noGo = 0, total = 4))

        val batch = repo.cachedRsvpsBatch(listOf("r-1", "r-2"))
        assertEquals(2, batch.size)
        assertEquals("confirmed", batch["r-1"]?.rsvps?.single()?.status)
        assertEquals(5, batch["r-1"]?.summary?.total)
        assertEquals("en_route", batch["r-2"]?.rsvps?.single()?.status)
        assertNotNull(batch["r-2"]?.summary)
    }

    @Test
    fun `Ed25519SosCrypto rejects 33-byte malformed PKCS8 without AIOOBE and imports PKCS8 v2`() {
        val malformed33 = ByteArray(33) { 0x11 }
        var threwIae = false
        try {
            Ed25519SosCrypto.importPrivateKeyPkcs8Der(malformed33)
        } catch (_: IllegalArgumentException) {
            threwIae = true
        }
        assertTrue("33-byte PKCS#8 input must throw IllegalArgumentException", threwIae)

        val kp = Ed25519SosCrypto.generateEd25519KeyPair()
        val rawSeed = Ed25519SosCrypto.exportRawPrivateKey(kp.private)
        val rawPub = Ed25519SosCrypto.exportRawPublicKey(kp.public)
        // RFC 8410 PKCS#8 v2 (OneAsymmetricKey) with trailing [1] BIT STRING publicKey
        val pkcs8v2 = byteArrayOf(
            0x30, 0x51, 0x02, 0x01, 0x01, 0x30, 0x05, 0x06,
            0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20
        ) + rawSeed + byteArrayOf(0x81.toByte(), 0x21, 0x00) + rawPub

        val imported = Ed25519SosCrypto.importPrivateKeyPkcs8Der(pkcs8v2)
        val payload = "rbs-pkcs8-v2-test".toByteArray()
        val sig = Ed25519SosCrypto.signEd25519(payload, imported)
        assertTrue(Ed25519SosCrypto.verifyEd25519(payload, sig, kp.public))
    }

    @Test
    fun `SensitiveFrameEnvelope rejects short KIND_SIGNED_CONTROL frames cleanly`() {
        val truncatedSignedControl = ByteArray(
            com.rutabikersync.app.core.mesh.SensitiveFrameEnvelope.HEADER_BYTES +
                com.rutabikersync.app.core.mesh.SensitiveFrameEnvelope.TAG_SIZE_BYTES
        ).apply {
            this[0] = com.rutabikersync.app.core.mesh.SensitiveFrameEnvelope.MAGIC_0
            this[1] = com.rutabikersync.app.core.mesh.SensitiveFrameEnvelope.MAGIC_1
            this[2] = com.rutabikersync.app.core.mesh.SensitiveFrameEnvelope.VERSION
            this[3] = com.rutabikersync.app.core.mesh.SensitiveFrameEnvelope.KIND_SIGNED_CONTROL
        }
        assertFalse(
            "Truncated KIND_SIGNED_CONTROL without 64-byte signature must not pass isEnvelope",
            com.rutabikersync.app.core.mesh.SensitiveFrameEnvelope.isEnvelope(truncatedSignedControl)
        )
    }

    @Test
    fun `VoiceCrypto handles repeated identical key and nonce without crashing ThreadLocal cipher`() {
        val key = ByteArray(com.rutabikersync.app.core.mesh.audio.VoiceCrypto.KEY_SIZE_BYTES) { (it + 7).toByte() }
        val nonce = com.rutabikersync.app.core.mesh.audio.VoiceCrypto.buildDeterministicNonce(1, 2, 3, 4)
        val plain = "frame-audio-test".toByteArray()
        val ct1 = com.rutabikersync.app.core.mesh.audio.VoiceCrypto.encrypt(key, nonce, plain)
        val ct2 = com.rutabikersync.app.core.mesh.audio.VoiceCrypto.encrypt(key, nonce, plain)
        assertTrue(ct1.contentEquals(ct2))
        val dec = com.rutabikersync.app.core.mesh.audio.VoiceCrypto.decrypt(key, nonce, ct2)
        assertTrue(plain.contentEquals(dec))
    }

    @Test
    fun `ClubApiClient exportUserData and deleteUserAccount delegate cleanly and clear session tokens`() = runTest {
        val store = InMemoryTokenStore().apply { saveRefreshToken("refresh-xyz") }
        val api = ClubApiClient(
            baseUrl = "http://127.0.0.1:1",
            tokenStore = store,
            ioDispatcher = mainDispatcherRule.testDispatcher,
            requestExecutorOverride = { method, path, _ ->
                when {
                    method == "GET" && path == "/v1/users/me/export" -> Result.success(
                        ClubApiClient.ApiResponse(
                            200,
                            kotlinx.serialization.json.buildJsonObject {
                                put("gdprCompliance", kotlinx.serialization.json.JsonPrimitive("ok"))
                            }
                        )
                    )
                    method == "DELETE" && path == "/v1/users/me" -> Result.success(
                        ClubApiClient.ApiResponse(200, null)
                    )
                    else -> Result.success(ClubApiClient.ApiResponse(404, null))
                }
            }
        )
        api.accessToken = "access-abc"
        api.currentUserId = "user-123"

        val exportRes = api.exportUserData()
        assertTrue(exportRes.isSuccess)
        assertTrue(exportRes.getOrNull().orEmpty().contains("gdprCompliance"))

        val deleteRes = api.deleteUserAccount()
        assertTrue(deleteRes.getOrNull()?.isSuccess == true)
        assertEquals(null, api.accessToken)
        assertEquals(null, api.refreshToken)
        assertEquals(null, api.currentUserId)
    }
}
