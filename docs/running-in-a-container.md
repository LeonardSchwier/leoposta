# Running Leoposta in a container

Leoposta ships as an OCI image that runs with `podman run` and `docker run`. It serves
the web app and the API on one port (3001).

## Get the image

There is no published image yet. [image.yml](../.github/workflows/image.yml) builds and
smoke-tests it for amd64 and arm64 on every push to `main`, and publishes only when a
version tag (`v*`) is pushed: the image goes to `ghcr.io/leonardschwier/leoposta:<version>`
and two `docker save` tarballs are attached to that version's release. Until the first
version exists, build it yourself.

## Fedora (podman)

```bash
git clone https://github.com/LeonardSchwier/leoposta.git && cd leoposta
podman build -t leoposta .
podman run -d --name leoposta -p 127.0.0.1:3001:3001 -v leoposta-data:/data leoposta
```

Print the sign-in link and open it once in each browser, then add your mail account under Settings:

```bash
podman exec leoposta node server/link.js
```

## Debian (docker or podman)

```bash
git clone https://github.com/LeonardSchwier/leoposta.git && cd leoposta
docker build -t leoposta .
docker run -d --name leoposta -p 127.0.0.1:3001:3001 -v leoposta-data:/data leoposta
```

From the first release on, a downloaded tarball works as well:
`docker load -i leoposta-image-linux-amd64.tar.gz` (the `arm64` tarball for a Raspberry Pi
or an Apple-silicon VM), then run the loaded image as above.

## Configuration

No secret is baked into the image. All settings are optional.

| Variable | Default | Purpose |
|----------|---------|---------|
| `LEOPOSTA_TOKEN` | random, kept in `/data/api-token` | API token. A new value signs all browsers out. |
| `LEOPOSTA_IMAP_PASS`, `LEOPOSTA_SMTP_PASS` | unset | Passwords for the first account, kept out of the data volume ([README](../README.md#credentials)) |
| `ALLOWED_ORIGINS` | `http://localhost:3001,http://127.0.0.1:3001` | Comma-separated browser origins allowed by CORS. Set it when you open the app under another host name. |
| `ALLOWED_HOSTS` | (empty) | Extra host names the server answers for. Loopback names and the host names in `ALLOWED_ORIGINS` are always allowed; any other `Host` header gets `403 host_not_allowed` (DNS-rebinding guard). |
| `PORT` | `3001` | Listening port inside the container |
| `LEOPOSTA_DATA_DIR` | `/data` | Where accounts, rules, scheduled mail and PGP keys are stored |

Example: `-e LEOPOSTA_TOKEN=change-me-to-a-long-random-string -e ALLOWED_ORIGINS=http://mail.lan:3001`.

| Item | Value |
|------|-------|
| Port | `3001/tcp` |
| Volume | `/data` (use a named volume, as above; with a bind mount on Fedora add `:Z` and make it writable for uid 1000) |
| User | `node` (uid 1000), never root |
| Healthcheck | `GET /api/health`, every 30 s |

Security note: the page itself holds no token, and mail is readable only after sign-in.
The connection is plain HTTP, though: publish the port on loopback as shown, or put it
behind a proxy with TLS ([ADR 7](adr/0007-browser-session.md)).

## Check your build

```bash
scripts/container-smoke.sh leoposta
```

## What was verified

Run by [scripts/container-smoke.sh](../scripts/container-smoke.sh) against the built image:
`/api/health` returns `{"ok":true}`, `/` serves the app, `/api` rejects a request without
a token (401), the served files hold no token, the sign-in link opens a session, the
process is not root (uid 1000), and the engine reports the healthcheck as healthy.

| Where | Engine | Result |
|-------|--------|--------|
| GitHub Actions, linux/amd64 and linux/arm64 | Docker | all checks passed for commit `164967b`, see [image.yml runs](https://github.com/LeonardSchwier/leoposta/actions/workflows/image.yml) |
| Developer machine (Manjaro, Docker 29.7) | Docker | all checks passed, using a locally assembled stand-in for the Node base image because the local Docker daemon could not pull from Docker Hub |

Not verified: `podman` itself (no Fedora machine was available). The image is a standard
OCI/Docker image and `podman load` reads `docker save` archives, but run it once and report problems.

