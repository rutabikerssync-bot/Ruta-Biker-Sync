package com.rutabikersync.app.core.transport

/**
 * Política pura (sin Android Framework) para reintentar un `ScanCallback.onScanFailed`.
 *
 * Códigos oficiales de `ScanCallback`:
 * 1 = SCAN_FAILED_ALREADY_STARTED, 2 = APPLICATION_REGISTRATION_FAILED,
 * 3 = INTERNAL_ERROR, 4 = FEATURE_UNSUPPORTED,
 * 5 = OUT_OF_HARDWARE_RESOURCES, 6 = SCANNING_TOO_FREQUENTLY.
 *
 * No reintentamos 1 (ya hay un scan activo) ni 4 (el hardware no lo soporta): un bucle
 * de reintentos ahí solo agrava la saturación. Para 2/3/5/6 usamos backoff acotado
 * 5 → 10 → 20 → 30 s, sin crecer indefinidamente.
 */
object BleScanBackoffPolicy {
    const val BASE_DELAY_MS: Long = 5_000L
    const val MAX_DELAY_MS: Long = 30_000L
    const val SCAN_FAILED_ALREADY_STARTED: Int = 1
    const val SCAN_FAILED_FEATURE_UNSUPPORTED: Int = 4

    fun shouldRetry(errorCode: Int): Boolean =
        errorCode != SCAN_FAILED_ALREADY_STARTED && errorCode != SCAN_FAILED_FEATURE_UNSUPPORTED

    fun delayMs(consecutiveFailures: Int): Long {
        val failures = consecutiveFailures.coerceAtLeast(1)
        var delay = BASE_DELAY_MS
        repeat(minOf(failures - 1, 3)) {
            delay = minOf(delay * 2, MAX_DELAY_MS)
        }
        return delay.coerceIn(BASE_DELAY_MS, MAX_DELAY_MS)
    }

    fun nextFailureCount(errorCode: Int, previousFailures: Int): Int =
        if (shouldRetry(errorCode)) previousFailures + 1 else 0
}
