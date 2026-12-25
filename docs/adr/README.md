# Architecture decision records

An ADR records **why** a decision was made, when it was made, and what it costs. It is
history, not a manual: for how things work now read [ARCHITECTURE.md](../../ARCHITECTURE.md),
[SECURITY.md](../../SECURITY.md) and [features](../features.md).

Rules:

- A decision that changes gets a **new** ADR. The old one is kept and its status line says
  "superseded by ADR n", so the reasons for both stay readable.
- Facts that drift (test counts, what CI covers) belong in the README or the architecture
  page. An ADR links to them instead of repeating them.
- Design documents for single features live in [../design](../design); an ADR is for a
  decision that shapes the whole project.

| ADR | Decision | Status |
|-----|----------|--------|
| [1](0001-separate-backend.md) | A Node.js backend next to the browser frontend | accepted |
| [2](0002-tauri-bundled-backend.md) | Desktop app: Tauri shell that spawns the bundled backend | accepted |
| [3](0003-api-token.md) | Shared API token, compared in constant time | accepted |
| [4](0004-offline-first-storage.md) | Offline cache and outbox in IndexedDB | superseded by ADR 6 |
| [5](0005-container-image.md) | Container image built per push, published per version | accepted |
| [6](0006-backend-owned-offline-copy.md) | The backend owns the offline copy | accepted |
| [7](0007-browser-session.md) | A browser signs in once and holds a session cookie | accepted |
