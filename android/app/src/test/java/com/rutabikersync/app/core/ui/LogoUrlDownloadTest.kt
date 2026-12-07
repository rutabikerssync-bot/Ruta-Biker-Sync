package com.rutabikersync.app.core.ui

import com.rutabikersync.app.core.network.ClubApiClient
import com.rutabikersync.app.core.network.TokenCipherStore
import com.rutabikersync.app.feature.groups.ClubRepository
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.net.InetAddress
import java.net.ServerSocket
import java.nio.file.Files
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

class LogoUrlDownloadTest {

    private class FakeTokenStore : TokenCipherStore {
        override val isUsingHardwareAndroidKeystore: Boolean = false
        override val requiresRelogin: Boolean = false
        private var token: String? = null
        override fun saveRefreshToken(refreshToken: String) { token = refreshToken }
        override fun loadRefreshToken(): String? = token
        override fun clear() { token = null }
    }

    private data class StubResponse(
        val statusLine: String,
        val contentType: String?,
        val body: ByteArray
    )

    private class LoopbackHttpServer(
        private val handler: (path: String) -> StubResponse
    ) : AutoCloseable {
        private val socket = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
        private val running = AtomicBoolean(true)
        val port: Int get() = socket.localPort

        private val thread = Thread {
            while (running.get()) {
                try {
                    val client = socket.accept()
                    client.use { s ->
                        val reader = BufferedReader(InputStreamReader(s.getInputStream()))
                        val requestLine = reader.readLine() ?: return@use
                        while (true) {
                            val line = reader.readLine()
                            if (line.isNullOrEmpty()) break
                        }
                        val path = requestLine.split(" ").getOrNull(1) ?: "/"
                        val resp = handler(path)
                        val out = s.getOutputStream()
                        val headerBuilder = StringBuilder()
                            .append("HTTP/1.1 ").append(resp.statusLine).append("\r\n")
                            .append("Content-Length: ").append(resp.body.size).append("\r\n")
                            .append("Connection: close\r\n")
                        if (resp.contentType != null) {
                            headerBuilder.append("Content-Type: ").append(resp.contentType).append("\r\n")
                        }
                        headerBuilder.append("\r\n")
                        out.write(headerBuilder.toString().toByteArray(Charsets.US_ASCII))
                        out.write(resp.body)
                        out.flush()
                    }
                } catch (_: Exception) {
                    if (!running.get()) break
                }
            }
        }.apply {
            isDaemon = true
            start()
        }

        override fun close() {
            running.set(false)
            runCatching { socket.close() }
            runCatching { thread.join(1_000) }
        }
    }

    private val samplePngBytes = byteArrayOf(
        0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52
    )

    @Test
    fun t1_isAllowedRemoteLogoUrl_enforcesHttpsInReleaseAndAllowsLoopbackOnlyInDebug() {
        assertTrue(BitmapMemoryCache.isAllowedRemoteLogoUrl("https://ruta-biker-sync.onrender.com/v1/groups/abc/logo?v=4", allowDebugLoopback = false))
        assertFalse(BitmapMemoryCache.isAllowedRemoteLogoUrl("http://ruta-biker-sync.onrender.com/v1/groups/abc/logo", allowDebugLoopback = false))
        assertFalse(BitmapMemoryCache.isAllowedRemoteLogoUrl("http://127.0.0.1:8080/logo.png", allowDebugLoopback = false))
        assertFalse(BitmapMemoryCache.isAllowedRemoteLogoUrl("http://localhost:8080/logo.png", allowDebugLoopback = false))
        assertFalse(BitmapMemoryCache.isAllowedRemoteLogoUrl("javascript:alert(1)", allowDebugLoopback = true))
        assertFalse(BitmapMemoryCache.isAllowedRemoteLogoUrl("file:///etc/passwd", allowDebugLoopback = true))

        assertTrue(BitmapMemoryCache.isAllowedRemoteLogoUrl("http://127.0.0.1:8080/logo.png", allowDebugLoopback = true))
        assertTrue(BitmapMemoryCache.isAllowedRemoteLogoUrl("http://localhost:8080/logo.png", allowDebugLoopback = true))
        assertFalse(BitmapMemoryCache.isAllowedRemoteLogoUrl("http://evil.example.com/logo.png", allowDebugLoopback = true))
    }

    @Test
    fun t2_fetchRemoteImageBytesWithDiskCache_downloadsImageFromLoopbackInDebug() {
        val tempDir = Files.createTempDirectory("rbs-logo-t2-").toFile()
        LoopbackHttpServer {
            StubResponse("200 OK", "image/png", samplePngBytes)
        }.use { server ->
            try {
                val url = "http://127.0.0.1:${server.port}/v1/groups/club-1/logo?v=4"
                val bytes = BitmapMemoryCache.fetchRemoteImageBytesWithDiskCache(
                    url = url,
                    diskCacheDir = tempDir,
                    allowDebugLoopback = true
                )
                assertNotNull(bytes)
                assertArrayEquals(samplePngBytes, bytes)
            } finally {
                tempDir.deleteRecursively()
            }
        }
    }

    @Test
    fun t3_resolveLogoUrl_preservesBase64DataUriAndExternalHttpsUrl() {
        val client = ClubApiClient(
            baseUrl = "https://ruta-biker-sync.onrender.com",
            tokenStore = FakeTokenStore()
        )
        val b64 = "data:image/jpeg;base64,/9j/4AAQSkZJRg=="
        assertEquals(b64, client.resolveLogoUrl(b64))
        assertEquals("https://cdn.example.com/logo.png", client.resolveLogoUrl("https://cdn.example.com/logo.png"))
        assertNull(client.resolveLogoUrl(null))
        assertNull(client.resolveLogoUrl("   "))
    }

    @Test
    fun t4_fetchRemoteImageBytesWithDiskCache_returnsNullOn404NonImageOrSvgWithoutCrash() {
        val tempDir = Files.createTempDirectory("rbs-logo-t4-").toFile()
        LoopbackHttpServer { path ->
            when {
                path.startsWith("/missing") -> StubResponse("404 Not Found", "application/json", """{"error":"LOGO_NOT_FOUND"}""".toByteArray())
                path.startsWith("/html") -> StubResponse("200 OK", "text/html; charset=utf-8", "<html>no</html>".toByteArray())
                path.startsWith("/svg") -> StubResponse("200 OK", "image/svg+xml", "<svg></svg>".toByteArray())
                else -> StubResponse("404 Not Found", "text/plain", ByteArray(0))
            }
        }.use { server ->
            try {
                val base = "http://127.0.0.1:${server.port}"
                assertNull(BitmapMemoryCache.fetchRemoteImageBytesWithDiskCache("$base/missing", tempDir, allowDebugLoopback = true))
                assertNull(BitmapMemoryCache.fetchRemoteImageBytesWithDiskCache("$base/html", tempDir, allowDebugLoopback = true))
                assertNull(BitmapMemoryCache.fetchRemoteImageBytesWithDiskCache("$base/svg", tempDir, allowDebugLoopback = true))
                assertEquals(0, tempDir.listFiles()?.size ?: 0)
            } finally {
                tempDir.deleteRecursively()
            }
        }
    }

    @Test
    fun t5_diskCache_writesOnFirstFetchAndServesFromDiskWithoutNetworkOnSecondFetch() {
        val hits = AtomicInteger(0)
        val tempDir = Files.createTempDirectory("rbs-logo-t5-").toFile()
        LoopbackHttpServer {
            hits.incrementAndGet()
            StubResponse("200 OK", "image/jpeg", samplePngBytes)
        }.use { server ->
            try {
                val url = "http://127.0.0.1:${server.port}/logo?v=1"
                val t0 = 1_700_000_000_000L

                val first = BitmapMemoryCache.fetchRemoteImageBytesWithDiskCache(url, tempDir, nowMs = t0, allowDebugLoopback = true)
                val second = BitmapMemoryCache.fetchRemoteImageBytesWithDiskCache(url, tempDir, nowMs = t0 + 60_000L, allowDebugLoopback = true)

                assertArrayEquals(samplePngBytes, first)
                assertArrayEquals(samplePngBytes, second)
                assertEquals(1, hits.get())
                assertEquals(1, tempDir.listFiles()?.size ?: 0)
            } finally {
                tempDir.deleteRecursively()
            }
        }
    }

    @Test
    fun t6_diskCache_refetchesWhenExpiredAndSurvivesUnwritableDiskCacheDir() {
        val hits = AtomicInteger(0)
        val tempDir = Files.createTempDirectory("rbs-logo-t6-").toFile()
        val blockingFile = File.createTempFile("rbs-logo-blocker-", ".tmp")
        LoopbackHttpServer {
            hits.incrementAndGet()
            StubResponse("200 OK", "image/png", samplePngBytes)
        }.use { server ->
            try {
                val url = "http://127.0.0.1:${server.port}/logo?v=2"
                val t0 = 1_700_000_000_000L
                val eightDaysMs = 8L * 24 * 60 * 60 * 1000

                BitmapMemoryCache.fetchRemoteImageBytesWithDiskCache(url, tempDir, nowMs = t0, allowDebugLoopback = true)
                BitmapMemoryCache.fetchRemoteImageBytesWithDiskCache(url, tempDir, nowMs = t0 + eightDaysMs, allowDebugLoopback = true)
                assertEquals(2, hits.get())

                // Fail-safe: si diskCacheDir es un archivo normal (mkdirs/writeBytes falla), devuelve los bytes igual
                val failSafeBytes = BitmapMemoryCache.fetchRemoteImageBytesWithDiskCache(url, blockingFile, nowMs = t0, allowDebugLoopback = true)
                assertArrayEquals(samplePngBytes, failSafeBytes)
            } finally {
                tempDir.deleteRecursively()
                blockingFile.delete()
            }
        }
    }

    @Test
    fun t7_resolveLogoUrl_resolvesRelativePathAgainstBaseUrlAndRejectsProtocolRelative() {
        val client = ClubApiClient(
            baseUrl = "https://ruta-biker-sync.onrender.com/",
            tokenStore = FakeTokenStore()
        )
        assertEquals(
            "https://ruta-biker-sync.onrender.com/v1/groups/e925d836-2283-4815-8199-372c51cf30f9/logo?v=4",
            client.resolveLogoUrl("/v1/groups/e925d836-2283-4815-8199-372c51cf30f9/logo?v=4")
        )
        assertNull(client.resolveLogoUrl("//evil.example.com/logo.png"))
        assertNull(client.resolveLogoUrl("http://insecure.example.com/logo.png"))
    }

    @Test
    fun t8_clubRepository_resolvesRelativeLogoUrlAndKeepsBase64Retrocompatible() = runBlocking {
        val relGroupId = "11111111-1111-4111-8111-111111111111"
        val b64GroupId = "22222222-2222-4222-8222-222222222222"
        val b64Logo = "data:image/jpeg;base64,/9j/4AAQSkZJRg=="
        val jsonPayload = """
            {
              "ledGroups": [
                {
                  "id": "$relGroupId",
                  "countryCode": "VE",
                  "name": "Club URL",
                  "logoUrl": "/v1/groups/$relGroupId/logo?v=4",
                  "principalLeader": "u1",
                  "tier": "RC"
                }
              ],
              "memberGroups": [
                {
                  "id": "$b64GroupId",
                  "countryCode": "CO",
                  "name": "Club Base64",
                  "logoUrl": "$b64Logo",
                  "principalLeader": "u2",
                  "tier": "MC"
                }
              ]
            }
        """.trimIndent()

        val client = ClubApiClient(
            baseUrl = "https://ruta-biker-sync.onrender.com",
            tokenStore = FakeTokenStore(),
            requestExecutorOverride = { method, path, _ ->
                if (method == "GET" && path.startsWith("/v1/groups")) {
                    Result.success(ClubApiClient.ApiResponse(200, Json.parseToJsonElement(jsonPayload).jsonObject))
                } else {
                    Result.success(ClubApiClient.ApiResponse(200, Json.parseToJsonElement("{}").jsonObject))
                }
            }
        )
        val repo = ClubRepository(apiClient = client)
        repo.syncClubsAndInvitations()

        val groups = repo.groups.value
        assertEquals(
            "https://ruta-biker-sync.onrender.com/v1/groups/$relGroupId/logo?v=4",
            groups.find { it.id == relGroupId }?.logoCustomUri
        )
        assertEquals(b64Logo, groups.find { it.id == b64GroupId }?.logoCustomUri)
    }

    @Test
    fun t9_clubApiClient_getMyGroups_requestsLogoModeUrl() = runBlocking {
        var capturedMethod: String? = null
        var capturedPath: String? = null
        val client = ClubApiClient(
            baseUrl = "https://ruta-biker-sync.onrender.com",
            tokenStore = FakeTokenStore(),
            requestExecutorOverride = { method, path, _ ->
                capturedMethod = method
                capturedPath = path
                Result.success(ClubApiClient.ApiResponse(200, Json.parseToJsonElement("""{"ledGroups":[],"memberGroups":[]}""").jsonObject))
            }
        )
        val res = client.getMyGroups()
        assertTrue(res.isSuccess)
        assertEquals("GET", capturedMethod)
        assertEquals("/v1/groups?logoMode=url", capturedPath)
    }
}
