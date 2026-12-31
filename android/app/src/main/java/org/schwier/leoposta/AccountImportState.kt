package org.schwier.leoposta

import androidx.lifecycle.ViewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

internal class AccountImportState : ViewModel() {
    private val pending = MutableStateFlow(false)
    val warning = pending.asStateFlow()

    fun saveColor(addition: AccountAddition?, save: (Account, AccountColor) -> Unit) {
        val color = addition?.color ?: return
        try {
            save(addition.account, color)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            pending.value = true
        }
    }

    fun dismiss() {
        pending.value = false
    }
}
