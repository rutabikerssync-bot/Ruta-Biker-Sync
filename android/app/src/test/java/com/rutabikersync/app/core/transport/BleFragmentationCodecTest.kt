package com.rutabikersync.app.core.transport

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Verifica la fragmentación transparente que permite texto cifrado en BLE legacy (29 B). */
class BleFragmentationCodecTest {

    @Test
    fun `CRC16 CCITT-FALSE valor de referencia`() {
        assertEquals(0x29B1, BleFragmentationCodec.crc16("123456789".toByteArray()))
    }

    @Test
    fun `payload pequeno genera un solo frame y hace round trip`() {
        val payload = ByteArray(10) { it.toByte() }
        val frames = BleFragmentationCodec.fragment(payload, 1)
        assertEquals(1, frames.size)
        assertEquals(BleFragmentationCodec.HEADER_BYTES + 10, frames[0].size)
        val rx = BleFragmentationCodec.Reassembler()
        assertArrayEquals(payload, rx.feed(frames[0]))
    }

    @Test
    fun `round trip multi fragmento fuera de orden incluyendo duplicados`() {
        val payload = ByteArray(100) { (it * 7).toByte() }
        val frames = BleFragmentationCodec.fragment(payload, 0x1234)
        assertEquals(7, frames.size)
        frames.forEach { assert(it.size <= BleFragmentationCodec.MAX_MANUFACTURER_PAYLOAD_BYTES) }

        val rx = BleFragmentationCodec.Reassembler()
        val reversed = frames.reversed()
        reversed.take(6).forEach { assertNull("fragmento intermedio", rx.feed(it)) }
        assertNull("duplicado no debe completar nada", rx.feed(frames[6]))
        assertArrayEquals(payload, rx.feed(frames[0]))
    }

    @Test
    fun `CRC invalido descarta el mensaje completo`() {
        val payload = "Gasolinera a 2 km · mensaje largo de prueba".toByteArray()
        val frames = BleFragmentationCodec.fragment(payload, 42).toMutableList()
        val bad = frames[0].copyOf()
        bad[bad.lastIndex] = (bad[bad.lastIndex].toInt() xor 0xFF).toByte()
        frames[0] = bad

        val rx = BleFragmentationCodec.Reassembler()
        frames.dropLast(1).forEach { assertNull(rx.feed(it)) }
        assertNull("CRC corrupto debe descartarse", rx.feed(frames.last()))
        assertEquals(
            "El descarte por CRC debe quedar medible en campo",
            1L,
            rx.stats.crcFailures.get()
        )
    }

    @Test
    fun `sesiones incompletas expiradas quedan medibles`() {
        val payload = ByteArray(40) { it.toByte() }
        val frames = BleFragmentationCodec.fragment(payload, 9)
        val rx = BleFragmentationCodec.Reassembler()
        val t0 = 1_000_000L
        assertNull(rx.feed(frames[0], nowMs = t0))
        assertNull(
            rx.feed(frames[1], nowMs = t0 + BleFragmentationCodec.SESSION_TIMEOUT_MS + 1L)
        )
        assertEquals(1L, rx.stats.expiredSessions.get())
    }

    @Test
    fun `trama normal pasa sin cambios por el reensamblador`() {
        val normal = ByteArray(20) { (it + 3).toByte() }
        val rx = BleFragmentationCodec.Reassembler()
        assertArrayEquals(normal, rx.feed(normal))
        assertNotNull(BleFragmentationCodec.Reassembler().feed(normal))
    }

    @Test
    fun `frames exceden el limite legacy solo por el overhead del codec`() {
        val maxText = ByteArray(120) { 0x41 }
        val frames = BleFragmentationCodec.fragment(maxText, 7)
        assertEquals(8, frames.size)
        frames.forEach {
            assert(it.size <= BleFragmentationCodec.MAX_MANUFACTURER_PAYLOAD_BYTES) {
                "frame de ${it.size} B excede el máximo legacy"
            }
        }
    }

    @Test
    fun `sobres sensibles de 52 y 120 B sobreviven a la fragmentacion BLE legacy`() {
        listOf(52 to 4, 120 to 8).forEach { (size, expectedFragments) ->
            val payload = ByteArray(size) { (it * 11).toByte() }
            val frames = BleFragmentationCodec.fragment(payload, 0x0B17)

            assertEquals("Payload de $size B", expectedFragments, frames.size)
            frames.forEach {
                assertTrue(
                    "fragmento de ${it.size} B excede ${BleFragmentationCodec.MAX_MANUFACTURER_PAYLOAD_BYTES} B",
                    it.size <= BleFragmentationCodec.MAX_MANUFACTURER_PAYLOAD_BYTES
                )
            }

            val rx = BleFragmentationCodec.Reassembler()
            var restored: ByteArray? = null
            frames.reversed().forEach { restored = rx.feed(it) ?: restored }
            assertArrayEquals(payload, restored!!)
        }
    }


    @Test
    fun `misma sessionId de distintos emisores no colisiona cuando hay sourceKey`() {
        val payloadA = ByteArray(40) { (it + 1).toByte() }
        val payloadB = ByteArray(40) { (100 - it).toByte() }
        val sessionId = 0x2222
        val framesA = BleFragmentationCodec.fragment(payloadA, sessionId)
        val framesB = BleFragmentationCodec.fragment(payloadB, sessionId)
        val rx = BleFragmentationCodec.Reassembler()

        // Interleave fragments from two different BLE sources that reused the same sessionId.
        for (i in 0 until framesA.size - 1) {
            assertNull(rx.feed(framesA[i], sourceKey = "AA:BB:CC:DD:EE:01"))
            assertNull(rx.feed(framesB[i], sourceKey = "AA:BB:CC:DD:EE:02"))
        }

        val outA = rx.feed(framesA.last(), sourceKey = "AA:BB:CC:DD:EE:01")
        val outB = rx.feed(framesB.last(), sourceKey = "AA:BB:CC:DD:EE:02")

        assertArrayEquals(payloadA, outA)
        assertArrayEquals(payloadB, outB)
        assertEquals(0, rx.activeSessionCount)
        assertEquals(0L, rx.stats.sessionMismatches.get())
        assertEquals(0L, rx.stats.crcFailures.get())
    }

    @Test
    fun `sin sourceKey mantiene compatibilidad por sessionId`() {
        val payload = ByteArray(30) { (it * 3).toByte() }
        val frames = BleFragmentationCodec.fragment(payload, 0x3333)
        val rx = BleFragmentationCodec.Reassembler()
        var out: ByteArray? = null
        for (f in frames) out = rx.feed(f) // legacy call, no sourceKey
        assertArrayEquals(payload, out)
    }
}
