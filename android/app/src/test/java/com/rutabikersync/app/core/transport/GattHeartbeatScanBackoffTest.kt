package com.rutabikersync.app.core.transport

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Verifica que el cliente GATT de heartbeats aplica el backoff sin resurrect tras stop. */
class GattHeartbeatScanBackoffTest {

    private class FakeBackend : HeartbeatGattClientBackend {
        var scanStarts = 0
            private set

        override fun startScanning(): Boolean {
            scanStarts++
            return true
        }

        override fun stopScanning() = Unit
        override fun connect(address: String): Boolean = true
        override fun requestMtu(mtu: Int): Boolean = true
        override fun subscribe(): Boolean = true
        override fun discoverServices(): Boolean = true
        override fun close() = Unit
    }

    private class CapturedScheduler {
        val delays = mutableListOf<Long>()
        val actions = mutableListOf<() -> Unit>()

        val handler: (Long, () -> Unit) -> Unit = { delayMs, action ->
            delays += delayMs
            actions += action
        }

        fun runLast() = actions.last()()
    }

    private fun client(backend: FakeBackend, scheduler: CapturedScheduler) = GattHeartbeatClient(
        backend = backend,
        localShortId = 1u,
        expectedPeerShortIds = setOf(2u),
        log = { },
        scheduleScanRetry = scheduler.handler
    )

    @Test
    fun `fallo reintentable agenda 5s y el reintento reinicia el scan`() {
        val backend = FakeBackend()
        val scheduler = CapturedScheduler()
        val client = client(backend, scheduler)
        assertTrue(client.startClient())
        assertEquals(1, backend.scanStarts)

        client.onScanFailed(6) // SCANNING_TOO_FREQUENTLY

        assertEquals(listOf(5_000L), scheduler.delays)
        assertEquals(1, backend.scanStarts)
        scheduler.runLast()
        assertEquals(2, backend.scanStarts)
    }

    @Test
    fun `fallos consecutivos escalan a 10s`() {
        val backend = FakeBackend()
        val scheduler = CapturedScheduler()
        val client = client(backend, scheduler)
        client.startClient()

        client.onScanFailed(6)
        client.onScanFailed(2) // APPLICATION_REGISTRATION_FAILED

        assertEquals(listOf(5_000L, 10_000L), scheduler.delays)
    }

    @Test
    fun `ya iniciado y hardware no soportado no se reintentan`() {
        val backend = FakeBackend()
        val scheduler = CapturedScheduler()
        val client = client(backend, scheduler)
        client.startClient()

        client.onScanFailed(1)
        client.onScanFailed(4)

        assertTrue("No debe haber reintentos", scheduler.delays.isEmpty())
        assertEquals(1, backend.scanStarts)
    }

    @Test
    fun `stopClient cancela resurreccion aunque venia un reintento programado`() {
        val backend = FakeBackend()
        val scheduler = CapturedScheduler()
        val client = client(backend, scheduler)
        client.startClient()

        client.onScanFailed(6)
        client.stopClient()
        scheduler.runLast()

        assertEquals("Tras stop no debe reiniciarse el scan", 1, backend.scanStarts)
    }
}
