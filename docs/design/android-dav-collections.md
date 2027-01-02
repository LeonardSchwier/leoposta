# Selecting DAV collections on Android

Leoposta uses its existing direct HTTPS connection to work with CardDAV address books, CalDAV event calendars and CalDAV task lists. A person with more than one collection can make another one the default for this account without deleting credentials. A person without a task list can create one after confirming the destination. No permission to the Android contacts or calendar database is requested. A system-wide sync adapter remains a separate [Android feature](android.md).

## Discovery and selection

Keep a separate encrypted choice per mail account and resource type. The active address book supplies new contacts, compose suggestions and contact file transfers. The active event calendar supplies new events and calendar file transfers. The active task list owns its tasks and direct steps. Changing one of these choices leaves both of the others alone. The Android screen opens one collection at a time. Linux can also overlay events from several calendars. This remains open on Android.

Retain the existing direct collection setup, including the confirmation of a missing trailing slash. When a saved address is available, show **Sammlung wechseln**. Before listing other collections, show the current server and request confirmation. Use the existing discovery rules for same-origin HTTPS, XML limits, successful properties and collection types. Look for an advertised home on the current resource or its current principal. Retain the current compatible collection if no home is advertised. Do not construct a parent path from a user-entered URL. Respect the existing limit of five homes and 2,000 compatible collections across them.

During initial discovery, open a directly recognized collection without
requiring permission to list its siblings. Only request siblings after the
user chooses to switch. A denied listing leaves the previous collection
available. When the server returns HTTP 403 for one home, keep checking
the other homes and show that discovery was incomplete. A home
denied inside HTTP 207 is also unavailable for creation. If every home
refuses the listing with HTTP 403, report the failure. An authentication
failure, redirect or temporary server error always stops discovery.

Show both the server title and full address. Require an explicit selection and a second confirmation before changing the default. Read the new collection first. If the read fails or the user cancels or locks the activity before saving, preserve the old choice. Check the original account, active login, current grant and coroutine before committing. After switching, show the new rows and clear earlier search results, selection, edits and step references. Reject concurrent writes and repeated confirmation. Credentials stay in the existing account-bound Android Keystore storage. Temporary login details remain in the unlocked composition and must never enter saved state, notices or logs.

Read every response inside the [WebDAV multistatus](https://www.rfc-editor.org/rfc/rfc4918.html#section-14.16).
A resource without successful content, a duplicate or an address outside
the collection fails the fetch. An optional trailing description may
accompany the responses. Preserve the limit of 5,000 resources per report
and 2,000 entries during discovery and file transfers. All responses are
also subject to the 2 MiB limit.

## Creating a task list

Use [CalDAV MKCALENDAR](https://www.rfc-editor.org/rfc/rfc4791.html#section-5.3.1) only at a server-advertised calendar home. Offer creation even when there are no existing task lists. Show the selected home and proposed display name before any write. The name is trimmed, limited to 200 UTF-16 code units as in the Linux form and valid XML text. Escape XML delimiters. Reject blanks, controls, malformed Unicode and a duplicate known calendar title at the same home. Treat the name only as display text. A new random UUID creates one path segment below the home. Request VTODO only and require creation on an unused path.

Issue one authenticated request without redirects or automatic retries. If creation or its verification is interrupted, direct the user to retrieve the list again and check the server before another attempt. A create request must never be resubmitted when the screen reopens. Require another explicit decision before another creation. After a successful create and read, select the newly created list. Do not change or remove an existing remote collection. Give no promise of automatic recovery from an ambiguous server response. Keep task edit safeguards scoped to the original collection.

## Shared evidence

Use bounded synthetic names, an existing event calendar, two address books and an existing task list on Radicale. Exercise the Linux and Android interfaces, inspect the chosen destinations on the provider and ensure the original collections are untouched. Check that the selected default survives reopening, a failed selection leaves the old one usable, a new list accepts a task and name text never determines its URL. Interrupt the first creation after a real MKCALENDAR receipt. Verify the app locks, stops before the next request, keeps the old selection and asks for review after unlocking. An independent client must find exactly one new empty task list. Keep the existing collection examples for successful and failed properties, origin restrictions and component filtering. Document the one-calendar limitation in the [capability catalogue](../android-parity.json).
