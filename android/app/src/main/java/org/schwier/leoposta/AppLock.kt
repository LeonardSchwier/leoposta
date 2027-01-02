package org.schwier.leoposta

import android.content.Context

internal enum class LockGate { Confirm, Warn, Open }

internal class AppLock(private val read: () -> Boolean, private val write: (Boolean) -> Unit) {
    val withoutLock: Boolean get() = read()

    fun gate(secure: Boolean): LockGate {
        if (secure) {
            requireAgain()
            return LockGate.Confirm
        }
        return if (read()) LockGate.Open else LockGate.Warn
    }

    fun continueWithout(secure: Boolean): LockGate {
        if (!secure) write(true)
        return gate(secure)
    }

    fun requireAgain() {
        if (read()) write(false)
    }

    companion object {
        fun of(context: Context): AppLock {
            val prefs = context.getSharedPreferences("app-lock", Context.MODE_PRIVATE)
            return AppLock({ prefs.getBoolean("without", false) }, { prefs.edit().putBoolean("without", it).apply() })
        }
    }
}
