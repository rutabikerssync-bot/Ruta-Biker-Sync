package com.rutabikersync.app.testing

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.TestDispatcher
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.rules.TestWatcher
import org.junit.runner.Description

/**
 * Reusable JUnit 4 rule that installs a fresh [TestDispatcher] on [Dispatchers.Main]
 * before each test and cancels/resets it cleanly afterwards to eliminate
 * `UncaughtExceptionsBeforeTest` and cross-test dispatcher contamination.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class MainDispatcherRule(
    private val dispatcherFactory: () -> TestDispatcher = { UnconfinedTestDispatcher() }
) : TestWatcher() {

    lateinit var testDispatcher: TestDispatcher
        private set

    override fun starting(description: Description) {
        testDispatcher = dispatcherFactory()
        Dispatchers.setMain(testDispatcher)
    }

    override fun finished(description: Description) {
        runCatching { testDispatcher.cancel() }
        Dispatchers.resetMain()
    }
}
