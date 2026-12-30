package org.schwier.leoposta

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel

private const val MAX_PLATFORM_REQUEST_CODE = 0xffff

internal class UnlockRequest(private val state: SavedStateHandle) : ViewModel() {
    private var autoPromptOnResume = true
    val pending: Int? get() = state["pending"]

    fun resume(): Boolean {
        if (pending != null || !autoPromptOnResume) return false
        autoPromptOnResume = false
        return true
    }

    fun stop() {
        autoPromptOnResume = true
    }

    fun begin(): Int? {
        if (pending != null) return null
        val code = (state.get<Int>("last") ?: 0) % MAX_PLATFORM_REQUEST_CODE + 1
        state["last"] = code
        state["pending"] = code
        return code
    }

    fun finish(code: Int, confirmed: Boolean, secure: Boolean): Boolean {
        if (pending != code) return false
        state.remove<Int>("pending")
        autoPromptOnResume = false
        return confirmed && secure
    }
}
