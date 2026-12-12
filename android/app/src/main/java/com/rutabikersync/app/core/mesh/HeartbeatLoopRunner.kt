package com.rutabikersync.app.core.mesh

import kotlinx.coroutines.CancellationException

/**
 * Bucle puro de heartbeat para poder probar la política de errores en JVM.
 * - re-lanza [CancellationException] (cancelación limpia)
 * - cualquier otro Throwable se reporta y el bucle continúa
 */
object HeartbeatLoopRunner {
    suspend fun run(
        isActive: () -> Boolean,
        intervalMs: () -> Long,
        emit: suspend () -> Unit,
        sleep: suspend (Long) -> Unit,
        onError: (Throwable) -> Unit = {}
    ) {
        while (isActive()) {
            val interval = intervalMs()
            try {
                emit()
            } catch (ce: CancellationException) {
                throw ce
            } catch (t: Throwable) {
                onError(t)
            }
            sleep(interval)
        }
    }
}
