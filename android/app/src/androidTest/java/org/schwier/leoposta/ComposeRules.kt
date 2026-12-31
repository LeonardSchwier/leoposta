package org.schwier.leoposta

import android.os.Looper
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.IdlingResource
import androidx.compose.ui.test.junit4.ComposeContentTestRule
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.test.espresso.IdlingPolicies
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.test.StandardTestDispatcher
import org.junit.runner.Description
import org.junit.runners.model.Statement

private fun timed(test: Statement) = if (InstrumentationRegistry.getArguments().getString("leopostaEmulator") != "software") test
else object : Statement() {
    override fun evaluate() {
        val resource = IdlingPolicies.getDynamicIdlingResourceErrorPolicy()
        val master = IdlingPolicies.getMasterIdlingPolicy()
        try {
            IdlingPolicies.setMasterPolicyTimeout(180, TimeUnit.SECONDS)
            IdlingPolicies.setIdlingResourceTimeout(120, TimeUnit.SECONDS)
            test.evaluate()
        } finally {
            IdlingPolicies.setIdlingResourceTimeout(resource.idleTimeout, resource.idleTimeoutUnit)
            IdlingPolicies.setMasterPolicyTimeout(master.idleTimeout, master.idleTimeoutUnit)
        }
    }
}

private fun timedRule(rule: ComposeContentTestRule): ComposeContentTestRule = object : ComposeContentTestRule by rule {
    override fun apply(base: Statement, description: Description): Statement = timed(rule.apply(base, description))
}

private fun timedRule(rule: ComposeTestRule): ComposeTestRule = object : ComposeTestRule by rule {
    override fun apply(base: Statement, description: Description): Statement = timed(rule.apply(base, description))
}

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
internal fun deviceComposeRule() = timedRule(deviceRule { createComposeRule(effectContext = it) })

@OptIn(ExperimentalTestApi::class)
internal fun deviceActivityRule() = timedRule(deviceRule { createEmptyComposeRule(effectContext = it) })
