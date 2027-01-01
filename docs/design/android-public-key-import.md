# Preserve the previous public key after a rejected import

Opening an OpenPGP file on Android suspends the editor. After the system file picker returns, require device confirmation again. Accept the file only for the selected account. The application reads at most 512 KiB from a content URI, parses the requested key type, obtains the fingerprint and applies the existing checks before storing a replacement. Changes to the private and public slots remain independent. Failure to read or inspect a key must leave the existing encrypted file intact.

The same [public key import example](../contracts/public-key-import.json) describes the visible result on Linux and Android. A public key can be selected and a later rejected file must preserve the stored fingerprint. Linux uses Preferences and its server keyring. Android uses DocumentsUI and an encrypted, account-specific slot. Only disposable public examples leave the test runner. Private fixtures stay on the host.

The native checks cover unreadable input and an otherwise ordinary public key issued after the device's current time. A clock difference between sender and recipient can prevent the library from reporting a fingerprint. Reject the operation in this case. Keep the platform clock and the library's normal checks. No import may submit mail or change the unread flag of a message in the test inbox.

Linux supports several keys. Android still holds one private and one public key per account. The tests do not establish full key-management parity. No change to key generation, signing, verification, encryption or the Android application permissions is required.
