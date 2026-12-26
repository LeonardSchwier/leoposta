# Publish your OpenPGP key and recover it

All actions are in Preferences, Accounts, PGP, on an own key.

## keys.openpgp.org

- "Publish…" opens a panel. "Upload public key" asks for confirmation and names what becomes public: the public key, its fingerprint and the user IDs in it, that everything in the public key is sent (comments, a photo, certifications of others), and that an upload cannot be fully undone.
- The server builds the upload from the public part of the stored key (`toPublic()`). The private key is not read into the request.
- The upload goes to the VKS API (`POST /vks/v1/upload`). The answer names the state of each address. For an address that is not published, "Send confirmation mail" asks for confirmation and calls `POST /vks/v1/request-verify`.
- Both server routes need `confirm: true` in the body.
- The host is fixed, https only, no redirects for a POST, answer at most 200 kB (`publicFetch.js`). `LEOPOSTA_KEY_LOOKUP_URL` replaces the base address for tests, as for the lookup.
- From the answer only the fingerprint, the known states of the key's own addresses and the token are used. Server error text is not passed on.
- The token stays in the open panel. It is not stored.

## Web Key Directory

The app cannot write to a web server, so it offers the files for download and shows both paths (advanced and direct method):

- one binary key per address, with only the user ID of that address, named by the z-base-32 SHA-1 of the local part,
- a `policy` file (one comment line; an empty file is also valid).

Nothing is sent. The files become public when the owner copies them to the web server.

## Recovery file and recovery phrase

- The phrase is 160 random bits (`crypto.randomBytes`), written in z-base-32 as 8 groups of 4.
- The recovery file is a standard OpenPGP message: the armored private key, encrypted with the phrase (with its hyphens) by `openpgp.encrypt`, so another OpenPGP program can open it too (not tested with GnuPG).
- The key inside has no passphrase of its own, so a forgotten passphrase can be recovered too. The phrase and the file together give the private key. The panel says so.
- To create the file, the passphrase of the key is needed. A key stored without a passphrase gets no recovery file, as it gets no backup file.
- A file is at most 900 kB. A key too large for that gets no recovery file, so that every file made can be restored.
- Restore accepts only the message the app writes (one password packet with iterated S2K, then integrity protected data), and checks this before any key derivation.
- The phrase is shown once. It is not stored, not logged, not part of the settings export or the offline copy.
- Restore needs the file, the phrase and a new passphrase. The key is stored only with that new passphrase. Restore leaves the key unlocked, as import does.
- If the account already has the same key, restore changes nothing until the owner confirms the replacement. The replacement does not merge: subkeys and user IDs added since the file was made are lost, and the question says so. A different key is added next to the existing keys and does not become the default.
- The passphrase check shares the limit of the unlock route (5 wrong tries, then one minute).

## Not done

- No upload to other key servers. No automatic upload of a new or changed key.
- No revocation of a published key.
