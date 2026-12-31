package org.schwier.leoposta

import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal class AccountColors(
    val choices: Map<Account, AccountColor>,
    val unavailable: Set<Account>
)

internal suspend fun loadAccountColors(context: Context, accounts: List<Account>): AccountColors =
    withContext(Dispatchers.IO) {
        val store = DraftStore(context)
        val choices = mutableMapOf<Account, AccountColor>()
        val unavailable = mutableSetOf<Account>()
        for (account in accounts) {
            try {
                store.color(account)?.let { choices[account] = it }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                unavailable.add(account)
            }
        }
        AccountColors(choices, unavailable)
    }

internal val AccountColor.swatch: Color get() = Color(0xff000000.toInt() or rgb)

@Composable
internal fun AccountColorWarning(imports: AccountImportState, unlocked: Boolean) {
    if (!unlocked) return
    val show by imports.warning.collectAsState()
    if (show) AlertDialog(
        onDismissRequest = imports::dismiss,
        title = { Text("Kontofarbe nicht gespeichert") },
        text = { Text("Das Konto wurde hinzugefügt. Wähle die Farbe in den Kontoeinstellungen erneut aus.") },
        confirmButton = { TextButton(imports::dismiss) { Text("Verstanden") } }
    )
}

@Composable
internal fun AccountColorPicker(
    position: Int, address: String, chosen: AccountColor?, enabled: Boolean, choose: (AccountColor?) -> Unit
) {
    var open by remember(address) { mutableStateOf(false) }
    OutlinedButton({ open = true }, Modifier.testTag("account-color-$position"), enabled = enabled) {
        Box(Modifier.size(16.dp).background(AccountColor.resolve(position, chosen).swatch, CircleShape))
        Spacer(Modifier.width(10.dp))
        Text("Kontofarbe · " + (chosen?.label ?: "Automatisch"))
    }
    if (open) AlertDialog(
        onDismissRequest = { open = false },
        title = { Text("Kontofarbe für $address") },
        text = {
            Column(Modifier.selectableGroup().verticalScroll(rememberScrollState())) {
                for (choice in listOf(null) + AccountColor.entries) {
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 48.dp).selectable(choice == chosen,
                            enabled = enabled, role = Role.RadioButton, onClick = {
                                open = false
                                if (choice != chosen) choose(choice)
                            }),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        RadioButton(selected = choice == chosen, onClick = null)
                        Box(Modifier.size(16.dp).background(AccountColor.resolve(position, choice).swatch, CircleShape))
                        Text(choice?.label ?: "Automatisch")
                    }
                }
            }
        },
        confirmButton = { TextButton({ open = false }) { Text("Abbrechen") } }
    )
}
