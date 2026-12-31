# Android mail shortcuts

The [mail controls](../features.md) have a common contract in [mail-shortcuts.json](../contracts/mail-shortcuts.json). Linux keeps its English help and bindings. Android shows the same keys with German action names in the mailbox. Both clients read the same fixture in tests. Bindings remain local to each native UI. There is no runtime download, new permission or external keyboard service.

## Keys and focus

Only the unlocked, resumed mail activity with window focus may handle a press. Detach when the mail surface leaves composition. Never retain callbacks across a change of activity, account or screen. Ignore key releases, repeated actions, Alt, unsupported modifiers and unrelated keys. Use the character produced by the current layout for printable keys, including question mark and slash. The app handles the Control or Meta versions it receives. The system can reserve combinations. Dialogs and pickers own their input. Text fields keep printable keys and editing arrows. The editor handles only its send command and Escape. Escape returns from a reader or a menu, clears an inbox selection, leaves search focus, or opens the normal decision about saving a draft.

F10 shows the account and folder list. Ctrl+, opens the current mail preferences, initially the monitoring controls and links to folder settings. Question mark shows the list of shortcuts. Ctrl+K focuses the palette. Load folder names on first use and keep the current folder's local messages available even if loading the list fails. Arrow keys move the palette highlight. Enter executes the highlighted command, opens the selected folder or opens the selected result. Slash focuses the sender and subject search. When typing, plain letters, question mark, deletion and arrows remain editing input.

## Selection and delivery

J and K or the arrows follow the same filtered order as the list and wrap at either end. From the reader Shift with an arrow returns to the list and selects the open letter and its neighbour. From the list the first Shift with an arrow starts at the appropriate edge. Extend from the last selected row and keep account, folder, query and current UID validity together. Selection alone changes no provider flags. Show the selected count and use the existing confirmation for batch read, star, archive and move. Never target a neighbouring row implicitly. Delete requires the reader confirmation. The existing final deletion warning in Trash applies. A command in a busy, moving, restoring or sending session cannot queue a second action.

Reply preserves the existing sender and thread handling. All new message bindings use the same draft lifecycle as the compose button. Ctrl+Enter uses the button's exact availability rules and normal send path, including delayed send and signature checks. A saved draft with an uncertain SMTP outcome cannot be sent by key. Holding a key cannot repeat the operation.

## Verification and limits

Real provider tests start from the native launcher, use physical key events, and verify IMAP folders and flags, To and Sent delivery and message counts from outside the app. Linux tests exercise matching commands in browser and desktop mode. Check typing in a search field and a draft, dismissal, repeat handling, invalid recipients and blocked resending. The catalogue pairs only cases with a Linux test, an Android host test and real device evidence. The single-pane Android layout has no resizable column dividers. Keep those entries open. Combined inbox, calendar, contacts and setup keep their native controls. The Android preferences surface and palette are narrower than the full desktop versions.

## Provider search

The palette offers actions and filters loaded messages. The folder search offers a separate server action including the To header and body, as in the inventory. Test a recipient that occurs only in To and a rejected server request. JavaMail can evaluate a rejected search locally, including loading full bodies. Instead use the same server-only search mechanism as contact mail. Use read-only windows of at most 500 positions, retain up to 500 latest matches and fail visibly on refusal or renumbering. Preserve the query and current rows for a retry. The header-only conversation and snooze paths use their own matching semantics.
