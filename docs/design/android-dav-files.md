# Native document exchange for DAV collections

[The Linux inventory](../features.md) covers importing vCards and events and exporting a live address book or calendar. Add the same actions to a connected collection in the [native client](android.md). A user can bring a standard file from another application, choose the remote destination and check the number of records before writing. Android system contact and calendar synchronization remains a separate decision.

## Device and data boundaries

Use the [system document picker](https://developer.android.com/training/data-storage/shared/documents-files) with a one-time content URI. Keep account, storage, calendar and contacts permissions unchanged. No access to another application's credentials or private data is needed. The screen identifies the account, collection and file type. Warn before exporting cleartext.

The picker may stop the activity. Keep only the pending operation, a binding to the originating account and DAV identity, progress counts and the temporary URI in memory. Load the selected collection again after device confirmation. A changed destination, canceled picker or missing request cannot start a transfer. Never restore an authentication grant, document or password from saved instance state. Discard previews on leaving the screen. Require another explicit confirmation to import. A job that is interrupted must stop issuing further writes and tell the user that some records may already be on the server.

## Format contract

Linux and Android both run [document fixtures](../contracts/dav-files.json). Cover UTF-8, structured contact names, folded properties, missing UIDs, all-day and timed events, nested alarms, recurrence exceptions and local time zone definitions. Follow [vCard](https://www.rfc-editor.org/rfc/rfc6350.html) and [iCalendar](https://www.rfc-editor.org/rfc/rfc5545.html) for line unfolding, component structure and CRLF output.

- Accept vCard 3.0 and 4.0. Preserve unedited properties and add a name and a stable identifier if absent. Count rejected and duplicate cards separately. Limit each card to 64 KiB.
- Group events by UID, retain exceptions and include the time zones each group uses. Skip scheduling requests and events that could send invitations. Treat attachments, links and alarm content as data. Never fetch linked resources or execute alarms during a transfer.
- Keep Android processing bounded. A file, serialized batch or server response may use up to 2 MiB. A batch may create at most 500 records. Reject invalid UTF-8 or an ambiguous container before writing. These limits and the create-only import policy differ from desktop behavior. Keep the corresponding catalogue entries partial.

## Physical lines

The existing `fold` in `DavDocument.kt` counts UTF-16 halves separately. A four-byte character following 72 or 73 ASCII bytes can reach byte 76 or 77. Count each Unicode code point before choosing a line break. The 75-byte limit includes the continuation space.

## Server contract

The first device test of a fresh address book saw only the account heading even after the login lookup completed. The setup section in `DavScreen.kt` was conditional on the loading state inside the lazy list builder. Determine the visible sections before building the list, so the change from loading to an empty account rebuilds it. The device test must edit all three fields before it can continue.

Direct setup used the supplied URL unchanged. Collection discovery included a trailing slash but manual entry could omit it. `Dav.child` and the file transfer client then rejected that address for child resources. Reuse discovery's directory conversion before asking the user to confirm the exact HTTPS destination. Apply the same rule to contacts, calendars and tasks. A previously saved address must keep its original value until the user explicitly confirms a proposed correction. Keep the existing child path restrictions.

The local HTTPS fixture reproduced an automatic repeat of every conditional PUT and DELETE after HTTP 503 with `Retry-After: 0`. The client in `Dav.kt` disabled connection retries, which did not prevent this response-driven retry. Mark the body of every DAV write as single-use, including the empty body of DELETE. The fixture must see each of an import, an edit and a deletion exactly once.

Conflicting versions of one occurrence must stop import. Compare the full component before collapsing identical duplicates. Two exceptions with different time zone parameters can have the same local date and time.

Use the existing same-origin HTTPS connection, strict child paths and credential handling. Obtain a fresh depth-one listing and matching records, including strong ETags. Reject malformed or incomplete responses and refuse empty exports. Export a single file containing every record, including events outside the visible range. Do not silently drop unsupported components or change a time zone. If a faithful export is impossible, explain the failure.

Check existing UIDs before writing. Never use a supplied UID as a path. Create with a conditional PUT to an opaque name under the chosen collection and skip an existing identity. Keep confirmations and totals for a partial import. Never retry a failed write automatically. Recheck server state before repeating an import. See [CardDAV](https://www.rfc-editor.org/rfc/rfc6352.html) and [CalDAV](https://www.rfc-editor.org/rfc/rfc4791.html).

## Verification

The test document provider must deliver results after the activity has finished launching the picker. A synchronous callback from inside the launch registered and removed Compose groups in quick succession. One device run crashed while Compose was disposing its slot table. Check the pending state on a separate idle turn before delivering a result and verify that the screen is idle before teardown. Repeat both journeys. The original framework exception does not identify a single cause.

A later device run reported access to the Compose snapshot observer from two threads. A dedicated test suspended a UI effect during background work and observed it resume on a worker with the default test rule. Use a standard test dispatcher in both kinds of Compose rule. Require the effect to resume on Android's main thread before accepting evidence for either format. This addresses the measured thread change in the test environment. The production dispatcher is unchanged.

The installed Compose test version can report idle while a scroll task on the standard test dispatcher is still waiting. This left the setup test looping in `performScrollTo()`. Both test rules register an idle check that runs work scheduled for the current virtual time on the main thread. Let Compose advance its own frame clock. A single scroll action must change the offset by the next idle check.

Run the Linux and Android parsers on the same fixtures, real Android transport tests on Radicale and a native document flow on an isolated emulator. Verify server state independently and compare both platforms' mapped results from the same commit. Test cancellation, wrong account, unavailable server, incomplete listing, malformed input, size limits, a second import and interruption after a successful PUT. Use only fictional records and a local test certificate confined to the test process.
