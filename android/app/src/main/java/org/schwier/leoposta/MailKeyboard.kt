package org.schwier.leoposta

import android.view.KeyEvent
import androidx.activity.compose.LocalActivity
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.platform.LocalFocusManager
import androidx.lifecycle.viewmodel.compose.viewModel

@Composable
internal fun Modifier.previewMailKeys(editor: Boolean): Modifier {
    val activity = LocalActivity.current as? MainActivity ?: return this
    fun fieldFirst(event: KeyEvent) = editor && event.keyCode == KeyEvent.KEYCODE_ESCAPE
    return onPreviewKeyEvent { !fieldFirst(it.nativeKeyEvent) && activity.handleMailKey(it.nativeKeyEvent) }
        .onKeyEvent { fieldFirst(it.nativeKeyEvent) && activity.handleMailKey(it.nativeKeyEvent) }
}

internal class MailInputFocus {
    private var owner: Any? = null
    val typingSecret get() = owner != null

    fun focus(field: Any, focused: Boolean) {
        if (focused) owner = field else if (owner === field) owner = null
    }
}

@Composable
internal fun Modifier.mailSecretField(): Modifier {
    val holder = (LocalActivity.current as? MainActivity)?.mailInput ?: return this
    val field = remember { Any() }
    DisposableEffect(holder, field) {
        onDispose { holder.focus(field, false) }
    }
    return onFocusChanged { holder.focus(field, it.isFocused) }
}

private fun KeyEvent.mailKey(): String = when (keyCode) {
    KeyEvent.KEYCODE_DPAD_DOWN -> "↓"
    KeyEvent.KEYCODE_DPAD_UP -> "↑"
    KeyEvent.KEYCODE_F10 -> "F10"
    KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> "Enter"
    KeyEvent.KEYCODE_ESCAPE -> "Esc"
    KeyEvent.KEYCODE_FORWARD_DEL -> "Delete"
    else -> {
        val modifiers = metaState and (KeyEvent.META_CTRL_MASK or KeyEvent.META_META_MASK).inv()
        val code = getUnicodeChar(modifiers)
        if (code in 32..126) code.toChar().uppercase() else ""
    }
}

internal fun UiSession.sendEnabled(): Boolean =
    page == Page.Write && !busy && !sending && !restoring && !moving && !uncertain &&
        recipients(to, cc, bcc) != null && (body.isNotBlank() || uploads.isNotEmpty()) &&
        subject.none { it.isISOControl() }

internal enum class MailDialog { Commands, Preferences, Help }

@Composable
internal fun MailKeyboard(
    s: UiSession, a: Account, frame: MailFrame, selection: InboxSelection,
    search: () -> Unit, typing: () -> Boolean, blocked: () -> Boolean,
    back: () -> Unit, show: (MailDialog) -> Unit, delete: () -> Unit
) {
    val activity = LocalActivity.current as? MainActivity ?: return
    val work = viewModel<InboxWork>()
    val focus = LocalFocusManager.current
    val page = s.page
    val source = s.folder
    val letter = s.selected?.takeIf { page == Page.Reader }
    val current by rememberUpdatedState<(KeyEvent) -> Boolean> { event ->
        if (s.account != a || s.page != page || s.folder != source || blocked() ||
            event.action != KeyEvent.ACTION_DOWN || event.isCanceled || event.isFunctionPressed ||
            event.isSymPressed || (event.isCtrlPressed && event.isMetaPressed)) {
            false
        } else {
            val command = mailShortcut(event.mailKey(), event.isCtrlPressed || event.isMetaPressed,
                event.isShiftPressed, event.isAltPressed, typing = page == Page.Inbox && typing(),
                editor = page == Page.Write)
            if (command == null || ((page == Page.Folders || page == Page.Move) && command != MailShortcut.Escape)) {
                false
            } else {
                if (event.repeatCount == 0 && !s.busy && !s.sending && !s.moving && !s.restoring &&
                    !work.working && selection.prompt == null && s.headerText == null &&
                    (page != Page.Reader || (letter != null && letter == s.selected))) {
                    val fresh = frame.current(s.letters, s.query, s.serverQuery, s.oldest)
                    when {
                        command == MailShortcut.Escape -> when {
                            page != Page.Inbox -> back()
                            selection.ids.isNotEmpty() -> selection.clear()
                            else -> {
                                s.query = ""
                                focus.clearFocus()
                            }
                        }
                        command == MailShortcut.Send -> if (s.sendEnabled()) s.send()
                        !fresh && (selection.ids.isNotEmpty() || command == MailShortcut.ExtendUp ||
                            command == MailShortcut.ExtendDown) -> Unit
                        command == MailShortcut.ExtendUp || command == MailShortcut.ExtendDown -> {
                            val delta = if (command == MailShortcut.ExtendDown) 1 else -1
                            if (selection.extend(frame.rows, letter?.uid, delta) && page == Page.Reader) s.navigate(Page.Inbox)
                        }
                        selection.ids.isNotEmpty() -> selectedChange(command, selection.ids, frame.rows)?.let {
                            selection.ask(it, work, a, source)
                        }
                        command == MailShortcut.Next || command == MailShortcut.Previous -> {
                            val delta = if (command == MailShortcut.Next) 1 else -1
                            val rows = frame.visible(s.letters, s.query, s.serverQuery, s.oldest)
                            mailNeighbour(rows, letter?.uid, delta)?.let(s::open)
                        }
                        command == MailShortcut.Compose -> s.write(null)
                        command == MailShortcut.Palette -> show(MailDialog.Commands)
                        command == MailShortcut.Menu -> s.showFolders()
                        command == MailShortcut.Preferences -> show(MailDialog.Preferences)
                        command == MailShortcut.Shortcuts -> show(MailDialog.Help)
                        command == MailShortcut.Search -> search()
                        letter != null -> when (command) {
                            MailShortcut.Reply -> s.write(letter)
                            MailShortcut.Archive -> s.fileSelected("Archive")
                            MailShortcut.Delete -> delete()
                            MailShortcut.Star -> s.star(letter)
                            MailShortcut.Read -> s.changeRead(letter)
                            MailShortcut.Move -> s.showFolders(true)
                            else -> Unit
                        }
                    }
                }
                true
            }
        }
    }
    DisposableEffect(activity, s, a, source, page) {
        val listener: (KeyEvent) -> Boolean = { current(it) }
        activity.mailKeys = listener
        onDispose { if (activity.mailKeys === listener) activity.mailKeys = null }
    }
}
