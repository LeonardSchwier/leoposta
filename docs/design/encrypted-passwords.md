# Encrypted stored passwords

`accounts.json` held the IMAP, SMTP and DAV passwords in plain text (mode 0600).
They are now stored encrypted.

## Format

`enc:v1:<key id>:<base64 of nonce, tag and ciphertext>`, AES-256-GCM. The account
id and the field name are authenticated, so a value cannot be moved to another
account or field. The key id is the first 8 hex digits of the key's SHA-256.
In memory the server holds the plain password, as before.

## Where the key lives

The first source that works seals new values:

1. `LEOPOSTA_SECRET_KEY` (at least 32 characters; its SHA-256 is the key).
2. The system keyring through `secret-tool` (one entry per data directory),
   on Linux with a session bus. `LEOPOSTA_KEYRING=off` skips it.
3. `secret.key` in the data directory, mode 0600.

A key is created only when there is a password to seal. Every source is tried
when a value is opened, by key id.

The key file protects a copy of `accounts.json` taken alone (a backup, a pasted
file, a `.corrupt-*` copy). It does not protect against someone who can read the
whole data directory. The keyring and the environment variable do.

## When the key is not available

The sealed value stays in the file unchanged, whatever else is saved. The account
has no password until the key is back or the user types the password again.
`GET /api/status` lists the affected addresses and the app says so.

A keyring that does not answer within 5 seconds is left alone until the next
start, so unlock it and restart Leoposta.

With `LEOPOSTA_IMAP_PASS` or `LEOPOSTA_SMTP_PASS` set, saving an account still
removes the first account's stored value of that password, as before.

## Migration

Plain values are sealed at start-up and the file is replaced atomically. No plain
copy is kept. `.corrupt-*` files written by older versions keep their plain text;
they are not rewritten. An older Leoposta cannot read sealed values: after a
downgrade the passwords must be typed again.
