package com.rutabikersync.app.core.transport

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

/**
 * Fragmentación transparente de payloads BLE para advertising legacy (máx. 29 bytes de
 * manufacturer data tras los 2 bytes del company ID 0x5242).
 *
 * Formato de cada fragmento (little-endian-safe, big-endian explícito):
 * - bytes 0..1:  MAGIC (0xA5, 0x5A) — prefijo de 2 bytes para evitar colisión con MeshPacket (20 B).
 * - bytes 2..3:  sessionId (uint16) aleatorio por mensaje.
 * - byte  4:     chunkIndex (uint8, 0-based).
 * - byte  5:     totalChunks (uint8).
 * - bytes 6..7:  crc16 (uint16) del payload completo (validación de reensamblado).
 * - bytes 8..:   datos del fragmento (max 21 B => frame de 29 B).
 *
 * No toca criptografía ni flooding: opera por debajo de MeshRelayEngine, que recibe el
 * paquete original íntegro exactamente una vez por sesión.
 */
object BleFragmentationCodec {

    const val MAGIC_0: Byte = 0xA5.toByte()
    const val MAGIC_1: Byte = 0x5A.toByte()
    const val HEADER_BYTES: Int = 8
    /**
     * Límite real de manufacturer data en advertising legacy: 31 B (PDU) - 3 B (flags AD)
     * - 1 B (length) - 1 B (AD type 0xFF) - 2 B (company ID 0x5242) = 24 B.
     * Confirmado en campo: 29 B produce ADVERTISE_FAILED_DATA_TOO_LARGE (errorCode=1).
     */
    const val MAX_MANUFACTURER_PAYLOAD_BYTES: Int = 24
    const val MAX_CHUNK_DATA_BYTES: Int = MAX_MANUFACTURER_PAYLOAD_BYTES - HEADER_BYTES // 16
    const val SESSION_TIMEOUT_MS: Long = 10_000L
    const val MAX_SESSIONS: Int = 128

    data class Fragment(
        val sessionId: Int,
        val chunkIndex: Int,
        val totalChunks: Int,
        val crc16: Int,
        val data: ByteArray
    )

    /**
     * Contadores de descarte del reensamblador. Antes no eran medibles: en la Prueba C
     * (`analisis_prueba_c.txt:93`) el informe decía "CRC no medible porque
     * `BleFragmentationCodec` no loguea descartes por CRC". Solo observabilidad; no cambia
     * el formato de wire ni la decisión de descarte.
     */
    data class ReassemblyStats(
        val crcFailures: AtomicLong = AtomicLong(0),
        val sessionMismatches: AtomicLong = AtomicLong(0),
        val expiredSessions: AtomicLong = AtomicLong(0)
    ) {
        fun reset() {
            crcFailures.set(0)
            sessionMismatches.set(0)
            expiredSessions.set(0)
        }
    }

    /** Tabla precalculada CRC-16/CCITT-FALSE (polinomio 0x1021) para evitar bucle bit a bit. */
    private val CRC16_TABLE: IntArray = IntArray(256) { index ->
        var crc = index shl 8
        repeat(8) {
            crc = if ((crc and 0x8000) != 0) ((crc shl 1) xor 0x1021) and 0xFFFF else (crc shl 1) and 0xFFFF
        }
        crc
    }

    /** Construye los frames listos para `addManufacturerData(0x5242, frame)` sin boxing de Bytes. */
    fun fragment(payload: ByteArray, sessionId: Int): List<ByteArray> {
        require(payload.isNotEmpty()) { "Payload vacío" }
        require(sessionId in 0..0xFFFF) { "sessionId fuera de rango uint16" }
        val totalChunks = (payload.size + MAX_CHUNK_DATA_BYTES - 1) / MAX_CHUNK_DATA_BYTES
        require(totalChunks <= 0xFF) { "Demasiados fragmentos ($totalChunks > 255)" }
        val crc = crc16(payload)
        val sidHi = (sessionId ushr 8).toByte()
        val sidLo = sessionId.toByte()
        val totalByte = totalChunks.toByte()
        val crcHi = (crc ushr 8).toByte()
        val crcLo = crc.toByte()
        val frames = ArrayList<ByteArray>(totalChunks)
        var offset = 0
        for (index in 0 until totalChunks) {
            val chunkLen = minOf(MAX_CHUNK_DATA_BYTES, payload.size - offset)
            val frame = ByteArray(HEADER_BYTES + chunkLen)
            frame[0] = MAGIC_0
            frame[1] = MAGIC_1
            frame[2] = sidHi
            frame[3] = sidLo
            frame[4] = index.toByte()
            frame[5] = totalByte
            frame[6] = crcHi
            frame[7] = crcLo
            System.arraycopy(payload, offset, frame, HEADER_BYTES, chunkLen)
            frames.add(frame)
            offset += chunkLen
        }
        return frames
    }

    /** Parsea un frame; devuelve null si no tiene el magic o está malformado. */
    fun parse(frame: ByteArray): Fragment? {
        if (frame.size < HEADER_BYTES + 1) return null
        if (frame[0] != MAGIC_0 || frame[1] != MAGIC_1) return null
        val sessionId = ((frame[2].toInt() and 0xFF) shl 8) or (frame[3].toInt() and 0xFF)
        val index = frame[4].toInt() and 0xFF
        val total = frame[5].toInt() and 0xFF
        val crc = ((frame[6].toInt() and 0xFF) shl 8) or (frame[7].toInt() and 0xFF)
        if (total == 0 || index >= total || frame.size > HEADER_BYTES + MAX_CHUNK_DATA_BYTES) return null
        val data = frame.copyOfRange(HEADER_BYTES, frame.size)
        if (data.isEmpty() || data.size > MAX_CHUNK_DATA_BYTES) return null
        return Fragment(sessionId, index, total, crc, data)
    }

    /**
     * Reensamblador concurrente. `feed(bytes)` devuelve:
     * - `bytes` si no es un fragmento (paquete normal de 20 B) => el caller lo emite tal cual.
     * - `null` si es un fragmento pero la sesion aun esta incompleta.
     * - el payload completo si todos los fragmentos llegaron y el CRC coincide.
     *
     * `sourceKey` aisla sesiones por emisor (p. ej. MAC BLE). Si es null/vacio se usa
     * la clave legacy solo por sessionId para compatibilidad.
     */
    class Reassembler(
        private val maxSessions: Int = MAX_SESSIONS
    ) {
        private data class Session(
            val total: Int,
            val crc16: Int,
            val chunks: MutableMap<Int, ByteArray> = ConcurrentHashMap(),
            @Volatile var lastUpdatedMs: Long = System.currentTimeMillis()
        )

        private val sessions = ConcurrentHashMap<String, Session>()

        val stats = ReassemblyStats()

        val activeSessionCount: Int get() = sessions.size

        internal fun sessionKey(sessionId: Int, sourceKey: String?): String {
            val normalizedSource = sourceKey?.trim()?.uppercase().orEmpty()
            return if (normalizedSource.isEmpty()) "sid:$sessionId" else "$normalizedSource|sid:$sessionId"
        }

        fun feed(bytes: ByteArray, nowMs: Long = System.currentTimeMillis(), sourceKey: String? = null): ByteArray? {
            val fragment = parse(bytes) ?: return bytes
            pruneExpiredSessions(nowMs)

            val key = sessionKey(fragment.sessionId, sourceKey)
            val session = sessions[key] ?: run {
                evictOldestIfAtCapacity()
                sessions.computeIfAbsent(key) {
                    Session(fragment.totalChunks, fragment.crc16, lastUpdatedMs = nowMs)
                }
            }
            session.lastUpdatedMs = nowMs
            if (fragment.totalChunks != session.total || fragment.crc16 != session.crc16) {
                stats.sessionMismatches.incrementAndGet()
                sessions.remove(key, session)
                return null
            }
            session.chunks[fragment.chunkIndex] = fragment.data
            if (session.chunks.size < session.total) return null

            // Atomic claim prevents duplicate emission when two threads deliver final chunks concurrently.
            if (!sessions.remove(key, session)) return null

            val payload = ByteArray(session.total * MAX_CHUNK_DATA_BYTES)
            var offset = 0
            for (i in 0 until session.total) {
                val chunk = session.chunks[i] ?: return null
                chunk.copyInto(payload, offset)
                offset += chunk.size
            }
            val result = payload.copyOf(offset)
            if (crc16(result) != session.crc16) {
                stats.crcFailures.incrementAndGet()
                return null
            }
            return result
        }

        private fun pruneExpiredSessions(nowMs: Long) {
            var expiredCount = 0L
            val iterator = sessions.entries.iterator()
            while (iterator.hasNext()) {
                val entry = iterator.next()
                if (nowMs - entry.value.lastUpdatedMs > SESSION_TIMEOUT_MS) {
                    if (sessions.remove(entry.key, entry.value)) {
                        expiredCount++
                    }
                }
            }
            if (expiredCount > 0L) {
                stats.expiredSessions.addAndGet(expiredCount)
            }
        }

        private fun evictOldestIfAtCapacity() {
            while (sessions.size >= maxSessions) {
                val oldest = sessions.entries.minByOrNull { it.value.lastUpdatedMs } ?: break
                if (!sessions.remove(oldest.key, oldest.value)) {
                    break
                }
            }
        }

        fun clear() = sessions.clear()
    }

    /** CRC-16/CCITT-FALSE (polinomio 0x1021, init 0xFFFF) mediante tabla de 256 entradas. */
    fun crc16(bytes: ByteArray): Int {
        var crc = 0xFFFF
        for (b in bytes) {
            val tblIdx = ((crc ushr 8) xor (b.toInt() and 0xFF)) and 0xFF
            crc = ((crc shl 8) xor CRC16_TABLE[tblIdx]) and 0xFFFF
        }
        return crc
    }
}
