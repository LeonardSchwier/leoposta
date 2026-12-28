# Several sender addresses per account

- An account has extra addresses, each with its own name, and optional
  catch-all domains, one per line (Preferences > Accounts > Edit).
- Compose shows "From" when there is more than one choice.
- A reply or forward starts from the address the mail was sent to (To or Cc).
  The account address wins if it was addressed too.
- The server accepts only the account address, a listed address or an address of
  any configured catch-all domain.
- OpenPGP signing and encryption work with the account address only.
- Not covered: Delivered-To for Bcc mail; invitation answers use the account
  address.
