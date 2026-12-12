package com.rutabikersync.app.core.mesh

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class HeartbeatLoopRunnerTest {

    @Test
    fun run_continuesAfterNonCancellationException() = runBlocking {
        var emits = 0
        val errors = mutableListOf<String>()
        var loops = 0

        HeartbeatLoopRunner.run(
            isActive = { loops < 3 },
            intervalMs = { 10L },
            emit = {
                loops += 1
                if (loops == 1) throw IllegalStateException("boom")
                emits += 1
            },
            sleep = { },
            onError = { errors += it.message.orEmpty() }
        )

        assertEquals(listOf("boom"), errors)
        assertEquals(2, emits)
        assertEquals(3, loops)
    }

    @Test
    fun run_rethrowsCancellationException() = runBlocking {
        var emits = 0
        var cancelled = false
        try {
            HeartbeatLoopRunner.run(
                isActive = { true },
                intervalMs = { 10L },
                emit = {
                    emits += 1
                    throw CancellationException("stop")
                },
                sleep = { }
            )
        } catch (e: CancellationException) {
            cancelled = true
        }
        assertTrue(cancelled)
        assertEquals(1, emits)
    }
}
