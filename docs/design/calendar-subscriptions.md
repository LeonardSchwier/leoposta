# Read-only calendar subscriptions on Android and Linux

Both applications use the same [examples](../contracts/calendar-subscriptions.json)
for one public iCalendar feed. The person adding it can see who will receive
the request, choose a local name, read its events, change the name or
remove the subscription. Events in a subscribed calendar cannot be
edited. The separate CalDAV calendar must not change.

## Adding a calendar

Keep the address private. Show only the host in the Android confirmation and the
list. Never attach account credentials, cookies or a DAV authorization
header. Continue to require HTTPS and a public host, validate TLS and
refuse redirects on Android. Translate webcal and webcals to HTTPS.
Require a public host name and the standard HTTPS port on Android.
Reject local names and numeric addresses before confirmation. If
an older record has an address the current client cannot use, keep
the other subscriptions available and let the user remove the old one.
Cancelling the Android confirmation makes no request. An empty name on
either client takes the feed's X-WR-CALNAME, then the public host if no
title was supplied. A local name always wins. Reject unsuitable
addresses, duplicates and the eleventh subscription before contacting
the provider. Ten is the maximum per Android mail account. Linux
maintains one subscription list in the local profile.

A failed first download must not create an entry. Keep the entered name
and address available to correct or retry. Only a successful bounded
download and parse can produce a new encrypted copy. Recheck the account,
the current operation, uniqueness and capacity before making that copy
visible. Reload the selected entry by identity. A failure during a write
must leave the previous list and all its copies usable.

## Opening, renaming and removing

An hour is 3,600,000 milliseconds. Reopening before that point uses the
local copy. Reopen at or after that point to fetch a replacement. The hour starts when the full download has been validated. Starting a
request never changes this timestamp. Reject a missing calendar terminator
or unbalanced event before an old copy can be replaced. A complete
calendar without events is a valid empty result. A
clock that has moved backwards forces a check on Android. A temporary
failure keeps a readable old copy with a warning. A missing or unreadable
copy must not be presented as a successfully loaded empty calendar.
Existing Android subscriptions without a successful download can retry
or be removed. Android uses its own encrypted copy after restart. Linux
retains a process-local cache and briefly delays a retry on failure.

A local rename preserves the address, copy and age. Deleting a subscription
requires confirmation, frees its slot and removes the private copy.
A delayed response cannot recreate a removed entry, undo a rename or
replace a more recent successful refresh. Keep the four-field Android
index format. Use a fresh internal copy identifier for each replacement.
A rename or a removal against a stale selection must fail visibly and
reload the list. Never report success after losing a concurrent change.
Publish the index only after the new encrypted file exists. Remove the
previous file only after publication. Names are local to the app. Display the input form first and the newest entry first.

Show an additional date at its own time, including on the saved copy.
Leaving during a download cancels the HTTP call and prevents publication
of an incomplete or cancelled result.

## Evidence and limits

Use the real Android activity with a system credential, a disposable
account, a separate local HTTPS provider and an empty Radicale calendar.
Supply the local provider and a clock through the instrumentation APK.
No endpoint override, root certificate or test flag belongs in the
application. Verify the provider's request log independently and require
no CalDAV mutations. Use Playwright with the Linux client in the PWA
and desktop shells. Verify the ten-slot limit, rejected initial
response, retry, name change, read-only view and removal over the real
local API. Check the exact hour and the failure path with the Linux cache
and Android tests under controlled clocks. Use both mailbox layouts.

The check covers the selected public calendar. Calendar overlays, system
calendar sync, Android account discovery and DAVx⁵ account credentials
are outside this contract. The client does not copy another app's data.
