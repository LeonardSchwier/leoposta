# Export and import of the settings

## The file

JSON with `format: "leoposta-settings"` and `version: 1`: preferences, mail rules, notification settings, the refresh interval, and for each account its name, address, servers, user names, signature and default calendar and address book.

It never holds passwords, PGP keys, S/MIME certificates or keys, or the download folder. A user name and password inside a CalDAV or CardDAV URL are removed.

## Import

- Nothing changes before "Import" is pressed. The dialog shows each changed preference as old and new value and each rule in words, and each part can be left out. Switched-off protections, the grammar check and rules that move mail are marked.
- Rules replace the current rules. The dialog says how many are replaced.
- For an existing account, import applies a supplied name, signature object, alias list, catch-all, colour and defaults. An explicit empty alias list or empty catch-all clears that setting. Omitted values and empty names leave existing settings in place. Servers and passwords stay unchanged.
- An account that does not exist is not created. After the import, "Set Up" fills the account form and names the servers that get the password. Servers outside the mail domain are marked. Importing the file again afterwards applies the default calendar and address book.
- Notification folders of accounts that are not in the file stay.
- If an account address repeats, the first supported record supplies its settings as a whole. Compare trimmed addresses without regard to case. Preserve the existing checks for invalid sender addresses in the file.
- Every value goes through the same server checks as a change by hand. A refused part is named, the other parts are still applied.
- A file over 5 MB, or one that is not this format, is refused.
