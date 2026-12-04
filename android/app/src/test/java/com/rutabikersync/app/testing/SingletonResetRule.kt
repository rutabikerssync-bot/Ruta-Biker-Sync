package com.rutabikersync.app.testing

import com.rutabikersync.app.core.audio.ConvoySignalAudioHub
import com.rutabikersync.app.core.audio.PttStateProvider
import com.rutabikersync.app.core.audio.SosToneHub
import com.rutabikersync.app.core.mesh.audio.PttAudioEngineHolder
import com.rutabikersync.app.core.mesh.sos.BleMeshSosBridge
import com.rutabikersync.app.core.mesh.sos.SosSigningHub
import com.rutabikersync.app.core.mesh.text.TacticalChatStore
import com.rutabikersync.app.core.moderation.BlockedUsersStore
import com.rutabikersync.app.core.uxtest.UxTestTracker
import com.rutabikersync.app.feature.routes.RideScheduleRepository
import com.rutabikersync.app.feature.routes.RouteDeviationDetector
import org.junit.rules.TestWatcher
import org.junit.runner.Description

/**
 * Reusable JUnit 4 rule that resets all mutable process-wide singletons before
 * and after each test so unit test classes run hermetically inside a shared JVM
 * (`forkEvery = 0`).
 */
class SingletonResetRule : TestWatcher() {

    override fun starting(description: Description) {
        resetAllSingletons()
    }

    override fun finished(description: Description) {
        resetAllSingletons()
    }

    companion object {
        fun resetAllSingletons() {
            runCatching { UxTestTracker.resetForTesting() }
            runCatching {
                TacticalChatStore.purgeR12()
                TacticalChatStore.peerProfileResolver = null
            }
            runCatching { BlockedUsersStore.clearAll() }
            runCatching {
                SosToneHub.setCustomPlayerForTesting(null)
                SosToneHub.pttStateProvider = PttStateProvider { false }
            }
            runCatching {
                ConvoySignalAudioHub.setCustomPlayerForTesting(null)
                ConvoySignalAudioHub.release()
                ConvoySignalAudioHub.pttStateProvider = PttStateProvider { false }
            }
            runCatching { PttAudioEngineHolder.release() }
            runCatching {
                RideScheduleRepository.setReturnPhase(false)
                RideScheduleRepository.clearCurrentRide()
                RideScheduleRepository.clearHistory()
            }
            runCatching { RouteDeviationDetector.reset() }
            runCatching { BleMeshSosBridge.clearCacheForTesting() }
            runCatching { SosSigningHub.resetForTesting() }
        }
    }
}
