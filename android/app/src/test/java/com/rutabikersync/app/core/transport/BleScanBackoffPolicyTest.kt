package com.rutabikersync.app.core.transport

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Contrato puro del backoff de `onScanFailed` (sin BluetoothAdapter ni Android Framework). */
class BleScanBackoffPolicyTest {

    @Test
    fun `backoff crece 5 10 20 30 y se topa en 30`() {
        assertEquals(5_000L, BleScanBackoffPolicy.delayMs(1))
        assertEquals(10_000L, BleScanBackoffPolicy.delayMs(2))
        assertEquals(20_000L, BleScanBackoffPolicy.delayMs(3))
        assertEquals(30_000L, BleScanBackoffPolicy.delayMs(4))
        assertEquals(30_000L, BleScanBackoffPolicy.delayMs(50))
        assertEquals(5_000L, BleScanBackoffPolicy.delayMs(0))
    }

    @Test
    fun `no se reintentan ya iniciado ni hardware no soportado`() {
        assertFalse(BleScanBackoffPolicy.shouldRetry(1))
        assertFalse(BleScanBackoffPolicy.shouldRetry(4))
        assertTrue(BleScanBackoffPolicy.shouldRetry(2))
        assertTrue(BleScanBackoffPolicy.shouldRetry(3))
        assertTrue(BleScanBackoffPolicy.shouldRetry(5))
        assertTrue(BleScanBackoffPolicy.shouldRetry(6))
    }

    @Test
    fun `el contador se reinicia tras un error no reintentable`() {
        assertEquals(3, BleScanBackoffPolicy.nextFailureCount(6, 2))
        assertEquals(0, BleScanBackoffPolicy.nextFailureCount(1, 2))
        assertEquals(0, BleScanBackoffPolicy.nextFailureCount(4, 9))
    }
}
