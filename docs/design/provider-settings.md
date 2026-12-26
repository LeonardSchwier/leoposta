# Server settings by provider

## Behaviour

- A new account has the button "Look Up Server Settings" next to the address. Nothing is looked up before it is pressed.
- The server asks, in this order: the public configuration database that Thunderbird uses, the DNS service records of the domain (RFC 6186), and the database again for the domain of the mail exchanger.
- Only the domain leaves the computer. The address and the password do not.
- The result fills the form. It is not saved until "Save".
- If the domain of the address changes, the looked-up servers are taken back out. A host typed by hand stays. Saving waits for a running lookup.
- Only encrypted connections are offered: TLS or STARTTLS.
- If a server is outside the domain of the address, the form names that server and asks the user to check it.
- If the provider wants another user name than the address, a "User name" field appears.
- If nothing is found, or a lookup fails, the form says so and keeps its values.

## Decisions

- No list of providers is built in. It would go stale, and the personal-data check forbids real mail hosts in the repository.
- The `autoconfig` host of the provider is not fetched. The server would fetch an address that the user chooses.
- `LEOPOSTA_AUTOCONFIG_URL` replaces the database address.
