# Leoposta Android development build

This is a work in progress. Do not use a production mailbox for testing. The APK has no release signature. Android requires signing before installation. Use a disposable test key on a separate copy for device testing. Keep signing keys outside this repository.

## Build on Linux x86_64

Install JDK 17, Rust stable with Cargo, Android SDK command-line tools and set ANDROID_HOME. After accepting the applicable SDK terms, run from the project root.

```sh
sdkmanager 'platforms;android-36' 'build-tools;35.0.0' 'build-tools;36.0.0' 'ndk;28.2.13676358'
rustup target add aarch64-linux-android x86_64-linux-android
cargo test --locked --manifest-path core/Cargo.toml
cd android
./gradlew --no-build-cache --rerun-tasks -Pkotlin.incremental=false :app:clean :app:testReleaseUnitTest :app:lintRelease :app:assembleRelease
./verify-apk.sh app/build/outputs/apk/release/app-release-unsigned.apk
```

Use a clean checkout and the command above when comparing unsigned releases.
Incremental Kotlin compilation can change the generated Compose code and
the baseline profile even when the final application sources match. To
reproduce a local build, use the same SDK, JDK and Rust toolchain in another
checkout, run the same command and compare the two unsigned APK files with
`cmp` before signing a test copy. Keep the SHA-256 printed by `verify-apk.sh`.

### Instrumenting a release test copy

The test package must match the app's build type. Kotlin can give internal
methods different names in debug and release builds. With a release app,
build the matching test package from the same commit, in the Android directory.

```sh
./gradlew -PleopostaReleaseTests=true :app:assembleReleaseAndroidTest
```

Sign a separate installation copy and the release test package with the same
disposable test key. The test APK is in `app/build/outputs/apk/androidTest/release/`.
Keep both copies and test material off personal devices. The launcher,
notification and recovery tests can run against this installation. The
standalone Compose journeys also use a test activity included in debug builds,
so run the complete suite with the debug app and debug test package. The
Gradle property selects the instrumented build type. It does not configure
app signing.

The Gradle build compiles both Rust targets. The wrapper verifies its Gradle distribution checksum. No signing key is needed for the release variant. Run `./gradlew connectedDebugAndroidTest` only with a clean isolated emulator or dedicated test device. These tests require an empty app profile and use fictional accounts.

## What the development build covers

- Android 10 or later, ARM64 or x86-64. Configure a system screen lock before launch. Android 10 uses the system PIN, pattern or password screen. Later versions offer device credentials or biometrics. After leaving the app, unlock again on return. Canceling keeps the mailbox locked until you retry. FLAG_SECURE limits screenshots and recent-app previews.
- Use the full address as login. Enter settings manually or explicitly look up the domain in the Thunderbird provider database. Review the hosts before signing in. IMAP and SMTP each support implicit TLS or mandatory STARTTLS. OAuth and separate SMTP passwords are pending.
- In an individual folder, search the server, change sort direction, select multiple rows, swipe, archive, undo supported moves, flag, mark unread and manage folders. Moving requires IMAP MOVE. Reversible moves also require UIDPLUS.
- In a [long folder](../docs/design/android-folder-order.md), **Älteste zuerst** starts at its first IMAP message. **Neueste zuerst** returns to the latest arrivals. The first page covers up to 100 messages. Load more to extend that range by 100. The list sorts the loaded headers by their Date field, so backdated mail can change position as you load more. A manual offline copy uses the same controls within its saved range. Server search sorts only the returned matches.
- With at least two accounts, open **Konten und Ordner** and **Alle Posteingänge**. Each row shows the account address and colour. Tap the star on one row or long press and select across accounts to change read status or stars. The result separates confirmed changes, queued changes and failures. Reopen or refresh the list for new mail. A restored draft takes precedence over opening a message.
- The reader presents a restricted HTML subset without a WebView or remote images. It supports conversation lookup, explicit local image and PDF previews, and a destination prompt for links. Raw messages are limited to 2 MiB. Use **Offline lesen** to select a time window and folders for a manual download. Offline read and star changes are queued for synchronization. Snooze deadlines are local to the scheduling device and may be delayed by Android.
- Compose with aliases, catch-all domains, CardDAV suggestions, To, Cc, Bcc, reply all, forwarding, signatures, formatted paste, optional Markdown formatting and up to eight attachments totalling 1 MiB. Each account has one encrypted local draft. The default undo window is 30 seconds. Android may defer scheduled delivery. Check Sent manually after an uncertain submission. A provider might also file its own Sent copy.
- Enable monitoring under **Konten und Ordner** and choose folders per account. Allow notifications in Android first. A visible foreground service maintains up to three direct IMAP IDLE connections. A persisted job requests checks every 15 minutes. Android power management, network loss and force-stop can interrupt or delay notifications. Reopen the app to resume continuous monitoring after interruption.
- Each monitored folder has its own [private notification](../docs/design/android-alerts.md). Tapping **Neue E-Mail** opens the corresponding folder after authentication, leaving the messages unread. The notification hides the account, folder, sender and mail text. An active editor, a restored draft or an outstanding action takes precedence. If Android blocks the mail channel, monitoring stays off.
- Configure first-match rules, export settings without passwords, and connect to CardDAV and CalDAV with separate credentials. Enter the HTTPS DAV root and choose a discovered collection, or supply its full URL. Discovery stays on the supplied origin. Select one collection per account and kind. Create, edit and delete contacts, tasks and calendar entries. Edit individual dates or a whole supported series, review duplicate contacts and subscribe to read-only public calendars. Complex recurrence and invitations still need work.
- The system lock gates the interface. Background jobs can use per-account Keystore keys after the first system unlock. Text protection is experimental. Inline OpenPGP and S/MIME support one peer and no encrypted attachments. S/MIME supports opaque signed data and authenticated envelopes with RSA and platform trust anchors, without online revocation checks. Only the recipient can decrypt an encrypted S/MIME Sent copy. Do not rely on this build for confidential mail.

### Background mail jobs

Leoposta declares Android’s [network state permission](https://developer.android.com/reference/android/Manifest.permission#ACCESS_NETWORK_STATE).
It is a normal install-time permission. Android requires it for scheduling
jobs with a network condition when [targeting Android 14 or later](https://developer.android.com/about/versions/14/behavior-changes-14).
The permission covers the condition used for scheduled delivery, waking
snoozed messages and periodic mail checks. The user still decides whether
to turn on folder monitoring and grant notification access.

By default, **Senden** holds the draft on this device for 30 seconds. The
local outbox keeps the text and attachments encrypted while the job waits.
Choose **Zurücknehmen** before it runs to return to the draft. The configured
time is the earliest delivery time. Android can delay a job during sleep or
without connectivity. If delivery is uncertain, check the mailbox before
choosing to send again.

The [shared delivery example](../docs/contracts/queued-delivery.json)
checks one message with an attachment. The Android test disconnects both
mail endpoints, queues the draft and reconnects before the job is due.
The [test design](../docs/design/android-network-jobs.md) explains the
limits of this check.

### Physical keyboards

In a mailbox press **?** for the [shortcut list](../docs/contracts/mail-shortcuts.json)
or **Ctrl+K** for actions, folders and up to 40 loaded messages. The palette
loads the current account's folders on demand. Use the up and down arrows and
Enter to select an item. **F10** opens accounts and folders. **Ctrl+,** opens
mail monitoring preferences. Android can reserve some key combinations.

Press **/** to focus search. Typing filters the loaded sender and subject
fields. Use **Server durchsuchen** to include the To field and message text
on the provider. A rejected search leaves the query available for retry.
The app displays up to 500 recent server results.

Navigate with **J**, **K** or the arrow keys. In a message, **R** replies,
**A** archives, **D** or **Delete** asks before deleting, **S** changes the
star, **U** marks unread and **V** opens the destination list. Hold **Shift**
with up or down for a selection. Confirm the batch action before it runs.
**Esc** exits the reader, clears a selection or leaves search.

**N**, **C** and **Ctrl+N** open the editor. **Ctrl+Enter** follows the send
button, including the undo window and protection against resending after a
lost SMTP confirmation. The editor keeps plain keystrokes as text. **Esc**
prompts you to keep or discard the draft. The phone layout has no column
dividers to resize.

### DAV scope

Leoposta reads and writes the selected remote collections directly. Confirm the DAV server before listing collections and review the destination URL before saving credentials. A server requiring a redirect needs its final HTTPS DAV URL. Reload to see other clients' changes. This build has no DAVx⁵ dependency, reads no other app's accounts and requests no device contacts or calendar permissions. It does not publish collections to other Android apps.

Direct setup shows the full collection address with its final slash before connecting. For an older saved address that lacks the slash, choose **Sammlungsadresse prüfen** and check the proposed destination before confirming. Canceling leaves the saved address unchanged.

Choose **Sammlung wechseln** to see other collections advertised by the
server. Check both the name and the full address. **Übernehmen** makes the
selected collection the default for this account on this device after it
opens successfully. Each account can use one address book, one event
calendar and one task list at a time. Switching leaves the remote data intact.

Under **Aufgaben**, choose **Neue Aufgabenliste** when the server offers a
calendar home. Check the home and name before choosing **Anlegen**. A new
list needs explicit VTODO support. If the result is uncertain, search again
and check which lists exist on the server before creating another one.
See the [selection and creation rules](../docs/design/android-dav-collections.md).

### Save mail for offline reading

Open **Konten und Ordner** and **Offline lesen** in a single account.
Choose **3 Monate**, **12 Monate** or **Alle**. The first selection covers
three months of Inbox. Include other folders below **Ordner auswählen**
and confirm **Jetzt kopieren**. You can select up to 100 folders including
Inbox. Dates refer to delivery, including the first day of the interval.

Each download checks the newest 5,000 positions per folder. A message
over 2 MiB keeps its list entry and needs a connection to open. The
screen reports encrypted payload sizes by folder. Keep enough free space
for the new copy alongside the old one. **Pause** takes effect between
requests. Choose **Fortsetzen** to continue or **Stoppen** to cancel.
Leaving this screen or locking the app stops a running download.

During a connection failure, open the account and its folders as usual.
The [encrypted copy](../docs/design/android-mail-copies.md) stays as
downloaded until you replace or remove it. A failed transfer preserves
the last complete copy. A successful replacement also clears the earlier
automatic cache for that account. **Kopie entfernen** removes the local
mail copy. The mail on the server, drafts and pending read or star changes
remain. The automatic cache can fill again when you use the mailbox online.

After reconnecting, refresh the folder to send pending read and star
changes. The offline list remembers up to 10,000 confirmed read or star
values per account separately from downloaded mail. Older values can
fall back to the downloaded state. Replace the copy to refresh which
messages are available, including after a server rebuild or deletion.

### An offline address book, event calendar or task list

Choose **Offline-Kopie** on the connected collection. Confirm **Kopie
anlegen** to store a private encrypted copy. **Neu abrufen** reads the latest
server data. The local view shows how old the copy is, its size and any
unsent changes. Searching the copy and saving a name, title or notes locally
works while disconnected. Unsupported items are read-only.

Open a pending item and choose **Übertragen** to request a single conditional
update. If the response is lost, use **Neu abrufen** to check the stored
version. Do this before another attempt. For a conflict, compare both versions
and decide whether to discard the local change. Discarding it has no effect
on the stored server item.

The copy stays bound to the displayed collection and username. **DAV-Passwort
ändern** tests a new password at that location. To switch collections or
remove the saved DAV login, resolve the pending changes and choose **Kopie
entfernen** first. Removing the whole mail account also deletes its offline
data, including unsent changes. A damaged copy requires separate confirmation
because its contents cannot be checked.

[Offline DAV storage](../docs/design/android-offline-dav.md) is local to
Leoposta. Background updates, offline creation, deletion and moves and
Android system-wide synchronization remain open.

### Calendar views

Connect a CalDAV event calendar and choose **Kalenderansicht**. Use **Zu Datum**
to enter a date such as `2027-02-10`. **Heute** returns to the current date.
The month and year show counts. Select a date to inspect its events. **Agenda**
shows the next 30 days including the selected date and omits empty dates.
Day and week use the device time zone. Swipe across the week to see the
remaining days. Open a day heading for its full list, including any events
that could not fit side by side. **Zur Kalenderliste** returns to search and
collection controls. Use **Alle** there to inspect items beyond the limits
of the calendar preview.

Select an empty hour for a new one-hour entry. Long press a timed event to
move it in 15-minute increments. On taller blocks, use the lower edge to
adjust the end. Tapping the event also exposes 15-minute adjustments. Review
the proposed times and choose **Zeit übernehmen** to write them. Cancelling
or leaving the app discards an unconfirmed proposal. After a conflict choose
**Neu abrufen**. If the result is uncertain, check the latest server version
before confirming **Ergebnis geprüft**.

The [calendar views](../docs/design/android-calendar-views.md) use the
selected online calendar. Quick changes are limited to supported individual
events with an explicit end and an unambiguous time. Use the details for
other actions. **Serie bearbeiten** and **Serie löschen** apply to every
occurrence, including additional dates. A single-date action appears only
when that date can be addressed independently. Unsupported series and time
zones can leave gaps. Multiple calendars in one view and offline time edits
remain open.

For a supported timed [series with exceptions](../docs/design/calendar-series.md),
open a date and choose **Serie bearbeiten**. Keep the date, time zone and
repeat rule. Changing the start from 09:00 to 10:00 also adjusts the dates
that were left out. A meeting individually moved to 14:00 still starts at
14:00. Check both times before saving. Changing a time can be unavailable
for dates with a clock change, additional dates or a fixed end cutoff.
**Serie löschen** requires confirmation and includes individual exceptions.

When using another client on the same calendar, refresh before editing an
older copy. On Linux, a stale date, gesture or deletion is rejected if the
server version has changed. Changes queued from two offline windows also
check which draft each window was showing. Open the latest version and
reapply the change if it is still needed. A series with additional dates
can span several days, including across daylight saving changes.

### Public calendar subscriptions

Under **Kalender** choose **Kalenderabonnements**. Enter an HTTPS or webcal
address for a public host and an optional name. Check the displayed host
before connecting. The provider receives your request and can see the full
address, including any token in it. Treat the address like a password.
Leoposta uses HTTPS without sending your mail or DAV login. Redirects are
disabled. A successful first download takes one of ten slots for the
current account. Leave the name blank to use the published calendar name
or the host.

Choose **Öffnen** to read the [saved calendar](../docs/design/calendar-subscriptions.md).
After an hour opening it requests a fresh copy. A warning tells you when
a refresh failed and you are reading the previous encrypted copy.
**Umbenennen** changes the local label. **Entfernen** asks before removing
the subscription and its copy. The provider's calendar remains unchanged.
The read-only calendar has its own monthly view and stays separate from
the active CalDAV collection and Android's system calendar.

### Tasks in the connected CalDAV list

Open **Kalender & Kontakte** and select **Aufgaben**. Task completion can
advance a daily, weekly, monthly or yearly repeat and reopen completed
steps. A step is a separate task with its own address. Deleting a parent
requires confirmation and includes its direct steps. Check any partial or
uncertain result in a fresh list before continuing. Only an explicit change
to the checkbox changes completion when editing notes.

The [task editor](../docs/design/android-task-details.md) saves one supported
display reminder relative to the due time. Leave the minutes blank to remove
it. Android due-time notifications remain open.
Weekly tasks created with one date use the same start and
due date as the Linux editor. Strict providers can refuse this convention.

### Contact fields and photos

The [address book editor](../docs/design/android-contact-fields.md) lets you add
and remove individual email addresses and phone numbers. It shows up to 33
values per type and retains additional values on the server. Enter a full
birthday as YYYY-MM-DD. Existing unsupported dates remain unchanged until
edited. Both clients use [shared vCard examples](../docs/contracts/contact-fields.json).

Use **Foto wählen** to select a static JPEG or PNG of up to 5 MiB. Android may
ask you to unlock the app again. Leoposta checks the active address book
before reading the file. The editor keeps unsaved changes in memory only.
A process restart can discard them. Pictures are resized to fit 256 × 256
pixels and encoded as JPEG on white. A new picture and the rest of the card
must fit in 64 KiB. Existing photos are kept by default. External images are
never downloaded. Changing several photos at once requires confirmation.
If another client changed the contact, reopen it to see the server version.

### People and their mail

Open a message and choose **Zu Kontakten hinzufügen**. Select a person from
From, To or Cc and review the name, address and CardDAV destination. Reply-To
and Bcc do not supply choices. If the address already exists, you can cancel or
choose **Trotzdem hinzufügen** to create a separate card. This check uses the
address book as last read. A concurrent change can introduce another duplicate.

Open **Kalender & Kontakte**, then choose **Alle E-Mails** on a contact to
search this account. The [contact search](../docs/design/android-address-book.md)
checks up to ten addresses against From, To, Cc and Bcc, including your own
private Sent copy. It skips spam and trash folders. It shows the newest 100
matches, the total and the folders it could not search. The search reads
headers only. More than 50,000 server candidates in one folder, a change to
message numbering or an IMAP refusal leaves that folder out of the results.
Opening a result loads its message in the original folder. Returning to the
list loads the other messages there.
These operations require a reachable mail server and address book.

### Choosing recipients

In a new message, type the beginning of a name or part of an email address
in **An**, **Cc** or **Bcc**. Each address has its own row. Tap a row, or use
the arrow keys and press Enter on the highlighted address. Escape dismisses
the list. Moving the cursor away from the end or switching fields leaves the
text alone. An already complete mailbox stays as typed.

The editor reads the active CardDAV book of this account when you open it.
It matches text locally and shows up to eight choices after excluding earlier
addresses in that field. If the book is unavailable, you can still type the
addresses. Reopen the editor after switching books. Linux also searches
other connected books. See the [common examples](../docs/contracts/contact-suggestions.json)
and [selection rules](../docs/design/android-contact-suggestions.md).

### Quoting a formatted message

Choose **Antworten** or **Allen antworten**. The editor starts with the
plain quote. Before editing the reply, tap **Formatiertes Zitat verwenden**
to preserve supported emphasis, HTTPS links, bullets and nested quotations.
Write above the quote and use **Vorschau** to check the result. The recipient
gets a plain alternative with visible link destinations as well as HTML.
Images and external styles are left out.

The option uses the message already open on this account. It is available for
a single HTML body or matching plain and HTML parts in a MIME alternative.
Protected content, separate inline bodies, preformatted text and messages
that exceed the conversion limits keep the plain reply. Forwarding and
reopening a draft do not offer a fresh conversion. See the [common
example](../docs/contracts/formatted-reply.json) and the [conversion
rules](../docs/design/android-formatted-replies.md).

### Moving contact and calendar files

Open the connected address book or calendar and choose **VCF-Datei** or **ICS-Datei**. To bring in data from another app, select a standard UTF-8 vCard 3.0/4.0 or iCalendar file with the system picker. Check the destination, the number of new entries and the reasons for any rejections before confirming. Import creates new entries. It skips existing UIDs, so it cannot update those records. If interrupted, reload the collection to check what arrived. Distinct UIDs can still describe the same person.

An Android file can contain up to 2 MiB, with up to 500 new records and 64 KiB per contact. Calendar import accepts personal events, groups exceptions by UID and excludes scheduling requests and non-display alarms. Use the tasks view for tasks. Unsupported structures or ambiguous time zones may prevent a transfer.

If Android locks Leoposta while the file chooser is open, confirm the device
credential again. Until then a returned file stays pending. Cancelling leaves
the app locked. Choose **Entsperren** when you want to resume. A process
restart may discard the pending choice.

Export reads the full collection from the server and checks the listing against the records and their versions. It requires a reachable server, strong ETags and complete responses within the size limit. Choose a trusted destination. The exported file is unencrypted. If a provider fails after creating the destination, an empty or incomplete file may remain.

### Incoming invitations and appointments

Open a downloaded message in the reader with a live mailbox connection. A
supported invitation shows the organizer, title, time and location. **Zusagen**,
**Vielleicht** and **Absagen** open a preview. Check the actual **Antwort an**
address and your own account. The reply goes to one organizer after you
choose **Antwort senden**. A matching From address alone cannot establish
who wrote the message.

At confirmation the app verifies the original mailbox, message identity
and flags with IMAP. If the check fails, reopen the message when online.
The cached body remains readable. Replies and calendar actions require
the live original even if SMTP and CalDAV still work.

A reply and a calendar change are separate operations. In the preview you
can choose to keep a personal copy in the selected calendar. Removing one
requires an extra choice. The personal copy includes a recognized meeting
link, but leaves out the original alarms, attendee list and scheduling
fields. A meeting opens only after you confirm the HTTPS destination.
Use **Zum Kalender hinzufügen** to save an event independently of a reply.
If the calendar change fails after sending, retry the calendar part alone.

A lost SMTP acknowledgement blocks further replies for the same meeting,
including after restart. Check the original invitation version, contact the
organizer if necessary and choose the matching outcome. Marking delivery as
confirmed never sends a message. The app keeps up to 512 encrypted receipt
records per account, including all unresolved replies. Removing the account
also removes this history. A confirmed delivery may still lack its Sent copy.

Supported German and English dates with a time and some inline booking
formats can show a **Terminvorschlag** when an online calendar is configured.
Check the time and calendar before saving. Older offline mail, junk folders,
ambiguous invitations, recognized authentication failures and unsupported
series are excluded. See the [examples](../docs/contracts/mail-calendar.json)
and [scope of the implementation](../docs/design/android-mail-calendar.md).

## Inbox rules

Choose **Konten und Ordner** and **Filterregeln**. Add up to twenty
conditions to a rule. The first active rule that meets every condition wins.
Choose a move destination, a star or an IMAP keyword. The server must
support the selected operation. Choose **Ab jetzt anwenden** to set the
current inbox as the starting point. This skips existing messages. A later
online refresh with no enabled rules also skips the messages it sees.

The [shared examples](../docs/contracts/inbox-rules.json) cover From, To,
Cc, subject and INBOX. Use the actual sender address and separate several
recipient addresses with a semicolon and space. Letter case is ignored.
A comparison can have up to 256 characters. Spaces count. There are limits
of 64 rules and 128 comparisons per account. Body matching and regular
expressions remain open.

Android processes at most 100 new messages per refresh. If a change was
left unconfirmed or the mailbox was replaced, check the mailbox before
choosing **Ausgangspunkt neu setzen**. Resetting skips everything currently
in the inbox. See the [design](../docs/design/android-inbox-rules.md)
and [device test](../tests/e2e-real/android-rules.device.ts).

## Importing a public key

In the message editor, use the account address as the sender and enter
one recipient in **An**. Leave Cc, Bcc and attachments empty. Select
**OpenPGP · Nachrichtentext** and **Öffentlich**, then choose the file.
Confirm the system lock again when
you return. A successful import replaces the public key for this account.
Check the fingerprint with the recipient through a separate channel.
If the file cannot be parsed or inspected, the previous key stays in
place. A device clock that is behind the key creation time can cause
the import to fail. Check the date and time on the device.

Android stores one public key per account. The Linux client can keep
several. See the [shared example](../docs/contracts/public-key-import.json)
and [device test](../tests/e2e-real/android-public-import.device.ts).

## Checking signed text

In the reader choose **OpenPGP prüfen und öffnen**. The result identifies
the key used for the inline signature, compares the address in a single
From header with valid user IDs and shows the fingerprint. Compare it
independently. A matching address alone does not establish identity.
The result covers the text in the dialog. Other MIME parts, attachments
and the outer headers remain outside the check.

For an opaque S/MIME signature choose **Absender und Signatur prüfen**.
A successful check displays the address and issuing authority. Android
does not check revocation lists. **Widerruf ungeprüft** remains visible
even after the signature, address and system certificate path pass.
Read the [display rules](../docs/design/android-signature-display.md) and
the [shared examples](../docs/contracts/mail-signatures.json).

## Checking an account

Open **Konten und Ordner** and **Kontostatus**. Choose **Verbindung prüfen**
for one account. The check opens the Inbox read-only, checks the SMTP
login and reads configured address books, calendars and task lists.
**Erneut prüfen** repeats the checks. No email is submitted and no queued
changes are sent. Leaving the screen clears the results.

The same screen lists saved message bodies, pending read and star changes,
unconfirmed operations and local DAV conflicts. Review those separately
under **Offline lesen**, **Geplanter Versand** or the collection's
**Offline-Kopie**. If the check reports **STARTTLS fehlt**, verify the
server address, port and TLS mode with your provider. Encryption remains
required. See the [shared cases](../docs/contracts/account-status.json)
and [device check](../tests/e2e-real/android-status.device.ts).

## Account colours and combined inboxes

Open **Konto hinzufügen**, then **Import, Export & Kontostatus** to choose a
colour for an existing account. **Automatisch** uses the account position.
An explicit choice is stored encrypted and exported as a palette name.
The [shared examples](../docs/contracts/account-colors.json) define the Linux
and Android colours and how to resolve duplicate addresses. Each platform
takes the first supported entry per address. The Android importer previews
the choice and adds new accounts only. It never replaces stored accounts.

The [combined list](../docs/design/android-inboxes.md) orders the loaded
messages by date, starting with 100 headers per account. Request older mail
in steps of 100 up to 5,000 per account. Unreachable accounts and cached
inboxes are identified separately. Use the individual folders to search or
file mail. Cross-account filing and undo remain open.

## Release status

See [the parity catalogue](../docs/android-parity.json) and [design](../docs/design/android.md). The branch workflow compares desktop tests with Android host and selected device results from the same commit. A feature can name a host test in `android`, a device journey in `androidDevice`, or both. Each named test is required. Full device parity remains open. Offline creation and moves, provider discovery beyond the database, invitation handling, key workflows, search and device coverage remain incomplete.

Android loads the Rust notification decision through JNI. For the Linux desktop bundle install the Rust target with `rustup target add wasm32-unknown-unknown`. The bundle script compiles the same code to WebAssembly when available. Run `bash scripts/test-notification-core.sh` to check the packaged implementation against the standalone JavaScript fallback.

## Adding a feature

Update the [feature inventory](../docs/features.md) and review the [catalogue](../docs/android-parity.json) together. Give new capabilities stable IDs. Include a Linux Playwright test and an Android test on the JVM or device for each new ID. Add a review reference for a platform-specific equivalent. Name the real cases, including their expected effects on the server. An incomplete new feature remains open until both implementations and tests are ready.

The [comparison](../docs/design/android-parity-continuity.md) runs on pull requests, merge groups and pushes to main. It rejects deleted IDs and lost Linux, Android host or device references. An existing reference may point to a renamed test. The normal workflow requires each mapped test to pass on the proposed revision. Reviewers still check the scope of each case and identify missing entries.

Use a shared example from `docs/contracts/` where the two clients implement
the same rule. The Android workflow runs all `server/lib/*Contract.test.js`
files alongside the catalogue checks. To run these checks and compare
a local branch with an up-to-date main, use the repository root.

```sh
node scripts/android-parity-continuity.js "$(git merge-base HEAD origin/main)"
node --test scripts/android-idle.test.js scripts/android-parity*.test.js server/lib/*Contract.test.js server/lib/offline/scope.test.js
```

## Local transport integration

After the release compile, run `android/integration/run.sh slash` and `android/integration/run.sh dot` from the repository root with Node 22, npm dependencies, Docker, Java 17 and OpenSSL available. The runner uses isolated test stack 76 and loopback TLS and STARTTLS listeners. First, IMAP and SMTP must reject the untrusted test certificate. A separate JVM then trusts that temporary certificate and exercises the compiled mail transport against Dovecot and the SMTP sink. It checks recipient rejection, a lost final SMTP response and a missing Sent folder by counting the resulting messages. It also checks attachment limits and the headers linking a reply to its parent. The Android UI and service lifecycle require separate device tests.

Run `android/integration/dav.sh` after the JVM tests to check collection discovery, HTTPS writes and stale-delete rejection against isolated Radicale stack 87.

## Native delivery on an emulator

Start a fresh Google-free x86-64 emulator with API level 29 or later. Select its serial explicitly
and make sure `adb` is on PATH. The runner installs both debug APKs and requires an empty Leoposta
profile. It refuses physical devices. From the repository root, with the same dependencies as above, run

```sh
export ANDROID_SERIAL=emulator-5580
android/gradlew -p android :app:assembleDebug :app:assembleDebugAndroidTest
android/integration/native-ui.sh slash
android/integration/native-ui.sh dot
```

Each run uses isolated stack 77, a temporary localhost certificate trusted only in the test
process, and loopback ports 19894 and 19466 on the emulator. It saves a fictional account in
Android Keystore, opens the native mailbox, composes a message, disables the send delay and
taps Send. An independent host process checks the SMTP envelope and reads both the recipient
Inbox and the sender's Sent folder over IMAP. Both copies must carry the same Message-ID,
addresses, subject and body. Full device parity and GrapheneOS release validation remain open.

The [mail and calendar journeys](../tests/e2e-real/android-invite.device.ts)
use a disposable IMAP and SMTP pair and an event calendar behind three local
TLS endpoints. They compare received messages, Sent copies, conditional
calendar writes and the stored events. The lost acknowledgement check stops
the test process, opens a newer version and then returns to the original
invitation for review. The transport runner separately withdraws permission
during IMAP filing and checks that no APPEND follows.

## Device lock and launcher

The [Android 10 launcher test](../docs/design/android-device-credential.md) starts
MainActivity on an isolated emulator with a disposable PIN. It opens a seeded
message and verifies the read flag on Dovecot. It also checks relocking after
backgrounding, cancellation, manual retry and recreation during confirmation.
When the app is in the background and Dovecot has acknowledged IMAP IDLE,
the runner adds another unread message. It requires the same connection to
receive EXISTS and checks Android for a notification with secret visibility,
a generic title and no mail text. The runner also checks the foreground
status and uses **Beenden** to stop the service. The monitor switch, the
system notifications and the catch-up job must all be off afterwards.
See [monitor startup](../docs/design/android-monitor-start.md).
Use a fresh test profile and keep personal credentials out of the runner.
The CI launcher tests disable system animations on the disposable emulator
as recommended by the [Espresso setup guide](https://developer.android.com/training/testing/espresso/setup).

The [notification journeys](../tests/e2e-real/android-alerts.device.ts) use
the same isolated Android 10 device. The permission case temporarily blocks
the test app's notifications and restores allowed access in the cleanup step.
The delivery case selects a second account's Work folder and checks the
notification action after unlocking. Dovecot must still show all the messages
unread. A second action exercises credential cancellation and manual retry.

The reconnect case repeats the same journey after closing the active
connection in the local test proxy. The runner waits for a new connection
and a fresh IDLE acknowledgement before sending mail. Android must receive
the private alert while the activity is still in the background. The
test covers a dropped connection with the monitor running. Battery saving
and extended sleep on a phone still require separate testing.

Separate local cases check the actual Android notification tags, replacement,
removal, draft recovery, undo and an inbox operation held in progress.

The launcher journey also delays a simulated colour write until the activity
stops. The failure must stay hidden on cancellation and be shown once after
the next successful confirmation. The [two-account test](../tests/e2e-real/android-inboxes.device.ts)
checks two inboxes and an archive with matching numeric UIDs. It covers
switching folders during a refresh, keeping a restored draft, encrypted
colour choices and selection across accounts. Playwright checks the
messages and their flags on Dovecot independently.

The [delivery and recovery test](../docs/design/android-parity-continuity.md)
launches the same activity in two separate app processes. The first sends one
message to To, Cc and Bcc, then another to a local recipient whose SMTP server
delivers the mail and drops the confirmation. The runner compares the SMTP
envelopes with Dovecot, including the saved copy, before it stops the app.
After a new PIN confirmation the second process must show the blocked draft.
The test chooses **Als gesendet abschließen** and checks that every recipient
still has exactly one message and that no second submission occurred.

A [second recovery test](../docs/design/android-manual-resend.md) chooses
**Geprüft – nicht zugestellt** instead. This unlocks the draft for editing.
The runner checks that nothing was sent on unlock. Only the next explicit
press of **Senden** submits it again. The unchanged message uses the same
Message-ID. Editing the message or changing the sender creates a new ID.
An SMTP server can deliver both copies even when their identifiers match.
Check the recipient and Sent folders before deciding to send again.

For local software emulation without KVM, export
`LEOPOSTA_SOFTWARE_EMULATOR=1` before starting the device tests.
This [test profile](../docs/design/android-device-timing.md) gives
Espresso more time to detect idle UI state and doubles the host
deadlines for ADB and Playwright. It keeps all assertions and runs
each case once. CI always uses the default profile and rejects this
setting. The Android app's timeouts are independent of this option.

The standalone device checks also run under Playwright. The runner requires
individual successful AndroidJUnitRunner results for the cases in
[`deviceStorageTests`](../scripts/android-parity-local.js). Add a case there
when introducing a new standalone instrumentation class. The same
[MIME message](app/src/androidTest/assets/offline-mail.eml) exercises the
Linux offline reader, the Android MIME parser and the Android cache.

The Markdown paste case needs a separate opt-in. Set
`LEOPOSTA_TEST_CLIPBOARD_AVD` to the exact name of the disposable Android 10
emulator you selected with `LEOPOSTA_TEST_AVD`. Use a fresh emulator with
clipboard sharing disabled and no personal data. The test stops if the
app has saved accounts, the window lacks focus or the clipboard is in use.
It places a short Markdown sample on the clipboard, cancels insertion,
then pastes it over a selection and checks the rendered preview. Cleanup
removes only the entry bearing this run's label. The runner requires the
complete set of results even when a test lacks permission.

The [folder order checks](../tests/e2e-real/android-order.device.ts)
use the same [125-message inbox](../docs/contracts/mailbox-order.json)
as the [Linux reader](../tests/e2e-real/reading.spec.ts). Both walk
the displayed rows in both directions and compare the server flags.
For the offline test, the runner disconnects IMAP during paging,
marks one message and delivers another before restoring the connection.
The launcher reloads the inbox during a second outage. The provider
check requires exactly the expected new UID and the one changed star.

The [offline mail journeys](../tests/e2e-real/android-copies.device.ts)
use the [same delivery windows](../docs/contracts/mail-copy.json) as
Linux. They replace and shrink a copy, disconnect the emulator from IMAP,
check an unavailable body and an attachment, interrupt a transfer,
require another unlock and confirm local removal. The host checks that
Dovecot kept the original messages and flags. A separate journey opens
and stars a saved message offline. It verifies the original flags before
reconnection, both changes on IMAP after refresh and both values in the
app after another disconnection.

The [contact editor test](../tests/e2e-real/android-contact-fields.device.ts)
edits an existing v4 photo contact, removes one address and the photo, then
attempts a stale change. It creates a new contact with two email addresses,
two phone numbers, a birthday and an image chosen in Android's document
picker. The test selects its own temporary PNG by name, confirms the PIN
again and checks the resulting JPEG. Playwright reads both vCards from
Radicale independently. The test-only client trusts the local fixture
certificate for the activity. No test certificate is installed on Android.

The [offline device suite](../tests/e2e-real/android-offline.device.ts) uses
the [same examples](../docs/contracts/dav-offline.json) as the Linux clients.
It covers local edits, conflict review, a missing response, the device lock,
credential renewal, ciphertext substitution, removal and the number of
conditional writes observed by the provider.

The same Playwright configuration runs two [DAV document journeys](../docs/design/android-dav-files.md)
on the emulator. The contact test checks the direct setup and correction dialogs,
including cancellation for a previously saved address. It opens the system document picker, recreates
the calling activity and cancels the picker. It checks that the new activity
receives the cancellation and allows another selection.

The two original transfers use temporary MediaStore documents. A test activity result
registry supplies their URIs to the Compose actions. The tests verify the
preview, confirmation, repeated import, contents of the exported file and a
server change made after preview. Playwright independently checks the resulting
resources on Radicale. Selecting a file with a third-party provider and use on
a physical device still require separate testing.

The [system picker cases](../tests/e2e-real/android-documents.device.ts) use
the launcher and Android 10 DocumentsUI for the whole VCF and ICS exchange.
Each test checks that a selected import has made no changes before confirmation
and that its newly created export is empty while locked. It adds another record
on the server while the save dialog is open, then checks the exported records.
The [address book case](../tests/e2e-real/android-addresses.device.ts) saves
the sender and Cc address, cancels a duplicate, searches mail and selects the
matching message in Archive. The host checks both cards and every read flag.
The isolated forwards on the emulator use ports 19991 and 19992 for mail
and CardDAV together and 19993 for the document cases.

The [series case](../tests/e2e-real/android-series.device.ts) uses port
19967 and compares two edits and a confirmed deletion against independent
Radicale reads and the exact validators. The
[subscription cases](../tests/e2e-real/android-feeds.device.ts) use a
separate calendar on port 19969 and a temporary HTTPS feed on port 19968.
They check the provider's requests, the refresh boundary, an incomplete
download, the ten-slot limit, reopening and removal. The separate calendar
must stay empty. The certificate and controlled clock are test inputs.

Use `additionalDeviceTests` beside `androidDevice` when two or more independent
journeys are required for one feature. Each name must be unique within that
feature. All must pass once on this revision. The comparison with the base
allows renamed tests and rejects a reduction in their number.
