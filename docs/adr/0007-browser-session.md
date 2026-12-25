# 7. A browser signs in once and holds a session cookie

Status: accepted, supersedes the token hand-over in [ADR 3](0003-api-token.md) and [ADR 5](0005-container-image.md)

## Context
The web build carried the API token in its JavaScript, and the server hands that file to
everyone who can reach the port: other users, containers and, with an open port, the network.
The token then stopped other web pages only.

## Decision
The built files hold no token. The server keeps it in the data directory (or takes
`LEOPOSTA_TOKEN`), and [link.js](../../server/link.js) prints a link with the token in the
fragment. The app sends it once to `POST /api/session` and gets a cookie derived from the
token: `HttpOnly`, `SameSite=Strict`, path `/api`. Ports of one host count as the same site, so
the server also checks `Sec-Fetch-Site` (or a header only the app's own script can set). The
desktop shell and scripts keep using the `x-leoposta-token` header.

## Consequences
- Each browser needs the link once. A new token signs all browsers out.
- The server keeps no session list, so one browser cannot be signed out alone.
- The container needs no entrypoint script and works with a read-only root filesystem; only
  `/data` is written.
- Cookies are not separated by port; see "Known limits" in [SECURITY.md](../../SECURITY.md).
