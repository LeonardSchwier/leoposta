# Several PGP keys per account, and GnuPG's keys

Agreed with the owner on 2026-12-03. The trigger was a mail encrypted to their second
key. Leoposta kept only one private key per account and reported "No decryption key
packets found".

## Several keys
- `pgp-keys/<account>.asc` holds every private key of the account, one armored block
  each, exactly as given (protected keys stay protected). The first key is the default
  and signs. Decryption uses every key.
- Saving reads **all** keys of a paste: several blocks, or several keys in one block
  (`gpg --export-secret-keys --armor`). Before, only the first was used and the rest was
  dropped without a word. Keys are added to the existing ones. A key already there is
  replaced in place. A passphrase unlocks every key it opens. If it opens none,
  nothing is stored.
- Decrypting reads the key IDs the message is encrypted to and uses the matching keys.
  - The matching key is locked: `pgp_locked`. The unlock tries the passphrase on every
    locked key.
  - No key matches: `pgp_wrong_key` with `keyIds`. The banner and the preview name the key.
- Routes: `DELETE /api/pgp/keys/:fingerprint` and `PUT /api/pgp/keys/:fingerprint/default`.
  `GET /api/pgp/status` has `keys[]` (fingerprint, key IDs, user IDs, protected,
  unlocked, default). The old single-key fields describe the default key.
- Settings → PGP lists the keys with their state, "Make default" and "Remove".

## GnuPG on this computer
- **Asked once, then automatic.** The setting `useGnupg` in `ui-state.json` is `true`,
  `false` or not asked yet. The question is "Use GnuPG keys" / "Don't use GnuPG"
  (`GnupgConsent.svelte`). It is asked on the setup screen and in Settings → PGP while
  GnuPG has secret keys and nothing is decided. Otherwise it is asked the first time a
  mail or a file can only be opened by a GnuPG key (`pgp_gnupg_available`, with the key
  IDs). Settings has a checkbox to change the answer.
- **The key stays in GnuPG.** For a mail none of Leoposta's own keys can open, gpg
  decrypts it (`gpg --batch --status-fd 2 --decrypt`):
  - GnuPG's own dialog (pinentry via gpg-agent) asks for the passphrase.
  - The private key is never copied.
  - The signature status comes from gpg's `GOODSIG`/`BADSIG`/`ERRSIG`; the file name
    from `PLAINTEXT`.
  - The wait is 3 minutes at most, the output 32 MiB at most.
  - The banner says "decrypted below by GnuPG". A cancelled dialog gives `gpg_failed`
    with "Try again".
- Listing reads only key IDs and user IDs (`--list-secret-keys --with-colons`). The list
  is cached until the keyring files change.
- `LEOPOSTA_GNUPG=off` turns it off. `npm run test:server` and the desktop smoke set it,
  and the e2e servers get their own empty `GNUPGHOME`, so tests never read a
  developer's keyring.
