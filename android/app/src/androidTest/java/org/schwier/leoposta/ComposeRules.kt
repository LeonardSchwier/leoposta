package org.schwier.leoposta

import android.os.Looper
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.IdlingResource
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.test.StandardTestDispatcher

private fun <T : ComposeTestRule> deviceRule(create: (CoroutineDispatcher) -> T): T {
    val dispatcher = StandardTestDispatcher()
    return create(dispatcher).apply {
        registerIdlingResource(object : IdlingResource {
            override val isIdleNow: Boolean
                get() {
                    check(Looper.getMainLooper().isCurrentThread)
                    dispatcher.scheduler.runCurrent()
                    return !Snapshot.current.hasPendingChanges()
                }
        })
    }
}

@OptIn(ExperimentalTestApi::class)
internal fun deviceComposeRule() = deviceRule { createComposeRule(effectContext = it) }

@OptIn(ExperimentalTestApi::class)
internal fun deviceActivityRule() = deviceRule { createEmptyComposeRule(effectContext = it) }
