package org.schwier.leoposta

import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import kotlinx.coroutines.test.StandardTestDispatcher

@OptIn(ExperimentalTestApi::class)
internal fun deviceComposeRule() = createComposeRule(effectContext = StandardTestDispatcher())

@OptIn(ExperimentalTestApi::class)
internal fun deviceActivityRule() = createEmptyComposeRule(effectContext = StandardTestDispatcher())
