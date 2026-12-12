package com.rutabikersync.app.core.transport

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class GattHeartbeatIngressBufferTest {

    private class NoopServerBackend : HeartbeatGattServerBackend {
        override fun addHeartbeatService(): Boolean = true
        override fun startConnectableAdvertising(): Boolean = true
        override fun stopConnectableAdvertising() = Unit
        override fun notify(address: String, value: ByteArray): Boolean = true
        override fun close() = Unit
    }

    @Test
    fun serverIngress_keepsNewestPackets_whenConsumerIsStalled() = runBlocking {
        val server = GattHeartbeatServer(backend = NoopServerBackend())
        val received = mutableListOf<Int>()
        val firstReceived = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()

        val job = launch(Dispatchers.Unconfined) {
            server.incomingPackets.collect { pkt ->
                received += (pkt.bytes[0].toInt() and 0xFF)
                if (received.size == 1) {
                    firstReceived.complete(Unit)
                    release.await() // simula consumidor atascado
                }
            }
        }

        // Primer paquete: confirma suscripci?n activa y luego bloquea consumidor.
        server.onCharacteristicWrite(
            "AA:BB:CC:DD:EE:01",
            GattHeartbeatServer.framesForPayload(byteArrayOf(0, 0x42), negotiatedMtu = 185).single()
        )
        withTimeout(1_000) { firstReceived.await() }

        // Mientras el consumidor est? atascado, entran 200 paquetes m?s (overflow de buffer 128).
        repeat(200) { i ->
            val value = (i + 1) and 0xFF
            val frame = GattHeartbeatServer.framesForPayload(byteArrayOf(value.toByte(), 0x42), negotiatedMtu = 185).single()
            server.onCharacteristicWrite("AA:BB:CC:DD:EE:0${i % 10}", frame)
        }

        release.complete(Unit)
        // Deja drenar el buffer.
        withTimeout(2_000) {
            while (received.size < 1 + 128) {
                yield()
            }
        }
        job.cancel()

        // 1 (consumido antes del atasco) + 128 m?s nuevos retenidos por DROP_OLDEST.
        assertEquals(129, received.size)
        assertEquals(0, received.first())
        assertEquals(73, received[1]) // 1..200 => conserva 73..200
        assertEquals(200 and 0xFF, received.last())
        assertTrue("debe registrar ofertas", server.ingressOfferedCount() >= 201)
    }
}
