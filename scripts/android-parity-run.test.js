import test from 'node:test'
import assert from 'node:assert/strict'
import { desktopCases, gradleCases, integrationCases, desktopArgs, verifyRevision } from './android-parity-run.js'

const make = (...statuses) => ({
  suites: [{ file: 'nested/one.spec.ts', suites: [{ specs: [
    { title: 'works', tests: [{ projectName: 'desktop', expectedStatus: 'passed', results: statuses.map(status => ({ status })) }] }
  ] }] }], errors: []
})

test('TLS requires the real Linux account journey, the native identity settings and an unlocked device', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  const row = features.find(f => f.id === 'account.tls-required')
  assert.equal(row.linux, 'accounts.spec.ts#a trusted IMAP IP certificate works in setup and when reading new mail')
  assert.equal(row.android, 'org.schwier.leoposta.MailTest.requiresVerifiedImplicitTls')
  assert.equal(row.androidDevice, 'android-credential.device.ts#Android 10 unlocks once, reads the selected message and notifies in the background via IMAP IDLE')
  assert.ok(row.partial && !('equivalent' in row))
})

test('both inbox directions and lazy paging use the same long folder on Linux and Android', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  const example = JSON.parse(readFileSync('docs/contracts/mailbox-order.json'))
  assert.ok(example.count > example.pageStep)
  assert.equal(example.oldest, 1)
  assert.equal(example.newest, example.count)
  for (const id of ['list.virtualization', 'list.date-order']) {
    const row = features.find(f => f.id === id)
    assert.equal(row.linux, 'reading.spec.ts#both date orders page through all 125 messages in a virtual list without changing IMAP UIDs or flags', id)
    assert.equal(row.android, 'org.schwier.leoposta.FolderOrderTest.liveAndManuallySavedHeadersHaveIdenticalPagesWithTheLookaheadRemoved', id)
    assert.equal(row.androidDevice, 'android-order.device.ts#Android switches a 125-message inbox between newest and oldest first and pages both ways without changing flags', id)
    if (id === 'list.date-order') assert.deepEqual(row.additionalDeviceTests, [
      'android-order.device.ts#Android keeps the newest 100 messages after offline paging fails and shows the refreshed star in both folder orders'
    ])
    assert.ok(row.partial && !('equivalent' in row), id)
  }
  for (const file of ['tests/e2e-real/reading.spec.ts', 'tests/e2e-real/android-order.device.ts']) {
    assert.match(readFileSync(file, 'utf8'), /docs\/contracts\/mailbox-order\.json/)
  }
})

test('public key import covers failed replacement and distinguishes the Android single-key slot', async () => {
  const { readFileSync } = await import('node:fs')
  const contract = JSON.parse(readFileSync('docs/contracts/public-key-import.json'))
  assert.equal(contract.id, 'pgp.import')
  assert.deepEqual(contract.afterRejection, {
    publicKeyCount: 1, fingerprint: 'unchanged', sent: 0, markRead: false
  })
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  const row = features.find(f => f.id === contract.id)
  assert.equal(row.linux, 'pgp.spec.ts#a rejected public key file leaves the saved fingerprint and unread mail unchanged')
  assert.equal(row.androidDevice, 'android-public-import.device.ts#Android preserves a public key after a rejected file in storage and the system document picker')
  assert.equal(row.android, null)
  assert.match(row.partial, /one public key per account/)
  for (const file of ['pgp.spec.ts', 'android-public-import.device.ts']) {
    assert.ok(readFileSync('tests/e2e-real/' + file, 'utf8').includes('docs/contracts/public-key-import.json'))
  }
})

test('signature results require explicit coverage of the message author and visible limitations', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  const example = JSON.parse(readFileSync('docs/contracts/mail-signatures.json'))
  assert.deepEqual(example.authors.map(author => author.matches), [true, false, false])
  assert.deepEqual(example.unsigned, ['subject', 'date', 'recipients'])
  const pgp = 'pgp.spec.ts#a signed mail with an added part: only the signed text is under the signature, and the signer is compared with the sender'
  const smime = 'smime.spec.ts#import, trust, learn a certificate from a signed mail, then send and read signed and encrypted mail'
  const device = 'android-signers.device.ts#Android identifies the OpenPGP signing key separately from From and keeps an untrusted S/MIME message unverified'
  for (const [id, source, proof] of [
    ['pgp.signer', pgp, 'PgpTest.signedTextNamesTheKeyAndDistinguishesTheAuthorFromAnUnrelatedSender'],
    ['pgp.mismatch', pgp, 'MailTest.onlyAnExplicitSingleAuthorCanBeComparedWithTheSigningAddress'],
    ['pgp.uncovered-content', pgp, 'PgpTest.signedTextNamesTheKeyAndDistinguishesTheAuthorFromAnUnrelatedSender'],
    ['smime.signature-check', smime, 'SmimeTest.signedAndEncryptedRoundTrip'],
    ['smime.sender-check', smime, 'SmimeTest.checkedTextNamesTheIssuerAndDisclosesUncheckedRevocationAndUnsignedHeaders'],
    ['smime.trust-chain', smime, 'SmimeTest.noAutomaticTrustOrAddressSubstitution'],
    ['smime.authority-display', smime, 'SmimeTest.checkedTextNamesTheIssuerAndDisclosesUncheckedRevocationAndUnsignedHeaders'],
    ['smime.revocation-disclosure', smime, 'SmimeTest.checkedTextNamesTheIssuerAndDisclosesUncheckedRevocationAndUnsignedHeaders']
  ]) {
    const row = features.find(f => f.id === id)
    assert.equal(row.linux, source, id)
    assert.equal(row.android, 'org.schwier.leoposta.' + proof, id)
    assert.equal(row.androidDevice, device, id)
    assert.ok(row.partial && !('equivalent' in row), id)
  }
})

test('account checks include service failures, queued changes and a read-only device retry', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  const example = JSON.parse(readFileSync('docs/contracts/account-status.json'))
  assert.deepEqual(example.checks.map(check => check.unavailable), ['imap', 'smtp', 'dav'])
  assert.deepEqual(example.afterCheck, { unread: 2, delivered: 0, davWrites: 0 })
  const device = 'android-status.device.ts#Android checks disconnected IMAP, SMTP and contacts, then reconnects without sending or replaying local edits'
  const mail = 'account-health.spec.ts#Account Health reports stopped mail copying and Sync Now repairs it'
  const smtp = 'account-health.spec.ts#Account Health names a broken outgoing server, opens the account settings, and reports it fixed'
  const dav = 'account-health.spec.ts#Account Health keeps a DAV failure visible until recovery without changing contacts, reading mail or sending'
  const queued = 'account-health.spec.ts#Account Health shows changes the server refused and dismisses them'
  for (const [id, test, proof] of [
    ['app.health-mail', mail, 'independentIncomingOutgoingAndDavChecksRecoverWithoutSending'],
    ['app.health-send', smtp, 'anSmtpGreetingWithoutAuthenticationDoesNotConfirmLogin'],
    ['app.health-copy', mail, 'partialSavedMailAndQueuedFlagsStaySeparateFromTheLiveConnection'],
    ['app.health-dav', dav, 'independentIncomingOutgoingAndDavChecksRecoverWithoutSending'],
    ['app.health-pending', queued, 'unconfirmedDavWritesAndConflictsAreDistinctFromPendingEdits'],
    ['app.retry', dav, 'independentIncomingOutgoingAndDavChecksRecoverWithoutSending'],
    ['offline.waiting', queued, 'partialSavedMailAndQueuedFlagsStaySeparateFromTheLiveConnection'],
    ['offline.failed', queued, 'unconfirmedDavWritesAndConflictsAreDistinctFromPendingEdits']
  ]) {
    const row = features.find(f => f.id === id)
    assert.equal(row.linux, test, id)
    assert.equal(row.android, 'org.schwier.leoposta.AccountStatusTest.' + proof, id)
    assert.equal(row.androidDevice, device, id)
    assert.ok(row.partial && !('equivalent' in row), id)
  }
  for (const [id, proof] of [
    ['account.add-manually', 'ManualAccountTest.distinctLoginPreservesPasswordAndRequiresTlsOnBothTransports'],
    ['send.schedule', 'DeliveryStateTest.neverSendEarlyOrWhenAcknowledgementIsMissing'],
    ['notify.arrival', 'MonitorPlanTest.earlierUnreadSurvivesReadTailAndUidGaps']
  ]) {
    const row = features.find(f => f.id === id)
    assert.ok(row.linux && row.androidDevice, id)
    assert.equal(row.android, 'org.schwier.leoposta.' + proof, id)
  }
})

test('offline mail windows, omitted bodies and transfer controls require Linux and Android results', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  const linux = [
    'offline-scope.spec.ts#Offline mail windows use delivery dates through the boundary, retain Inbox and never delete source messages',
    'offline-large.spec.ts#a message over 100 MiB keeps its offline metadata and stays unread when its uncopied body cannot be opened',
    'offline-read.spec.ts#with the mail server stopped, folders, lists, mail, attachments and search all work from the copy; when it is back the note is gone',
    'offline-pause.spec.ts#Pause in Preferences > Offline stops the copy of new mail, Resume copies it'
  ]
  const device = [
    'android-copies.device.ts#Android replaces three offline mail windows, excludes Archive and reads the saved folder after IMAP disconnects',
    'android-copies.device.ts#Android pauses and cancels an offline download, locks, resumes a new one and reviews a damaged copy',
    'android-copies.device.ts#Android keeps the saved MIME message, headers and attachment after failure and never marks a missing body read',
    'android-copies.device.ts#Android reads and stars saved mail offline, syncs both flags over IMAP and keeps them after a second disconnect'
  ]
  for (const [id, source, proof, journey] of [
    ['folders', 2, 'StoreTest.replacementSurvivesReopeningAndRetiresOnlyThePreviousGeneration', 0],
    ['lists', 2, 'IndexTest.packedIdentitiesPreserveUnsignedUidOrderAndRequireMatchingValidity', 0],
    ['metadata-only', 1, 'TransferTest.anOversizedMessageKeepsItsListEntryAndDoesNotTriggerABodyRead', 2],
    ['missing-body', 1, 'ChoiceTest.encryptedPayloadUsageAndMissingContentAreReportedIndependently', 2],
    ['progress', 3, 'ChoiceTest.encryptedPayloadUsageAndMissingContentAreReportedIndependently', 1],
    ['scope-all', 0, 'TransferTest.readsAtMostFiveThousandRecentPositionsInSmallBatches', 0],
    ['scope-year', 0, 'IndexTest.contractWindowsIncludeBoundaryDaysAndClampMonthEnds', 0],
    ['scope-quarter', 0, 'IndexTest.contractWindowsIncludeBoundaryDaysAndClampMonthEnds', 0],
    ['exclude-folders', 0, 'ChoiceTest.inboxIsAlwaysSelectedAndNewCopiesStartSmall', 0],
    ['local-only-removal', 0, 'StoreTest.localClearingSurvivesAnInterruptedRetirement', 0],
    ['pause-mail', 3, 'StoreTest.cancellingTheJobAfterTheLastWriteLeavesTheFormerCopyCurrent', 1]
  ]) {
    const row = features.find(f => f.id === 'offline.' + id)
    assert.equal(row.linux, linux[source], id)
    assert.equal(row.android, 'org.schwier.leoposta.MailCopy' + proof, id)
    assert.equal(row.androidDevice, device[journey], id)
    assert.ok(row.partial && !('equivalent' in row), id)
    if (id === 'local-only-removal') assert.deepEqual(row.additionalDeviceTests, [device[2]])
  }
  for (const id of ['bodies', 'headers', 'attachments', 'flags']) {
    const row = features.find(f => f.id === 'offline.' + id)
    assert.ok(row.androidDevice.startsWith('android-local.device.ts#'), id)
    assert.deepEqual(row.additionalDeviceTests, id === 'flags' ? [device[2], device[3]] : [device[2]], id)
  }
  for (const file of ['tests/e2e-real/offline-scope.spec.ts', 'tests/e2e-real/android-copies.device.ts']) {
    const source = readFileSync(file, 'utf8')
    assert.ok(source.includes('./helpers-mail-copy') && source.includes('copyWindows'))
  }
  assert.ok(readFileSync('tests/e2e-real/helpers-mail-copy.ts', 'utf8').includes('docs/contracts/mail-copy.json'))
})

test('mail calendar actions require shared examples, Linux journeys, Android device checks and conditional provider writes', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  const linux = [
    'mail-calendar.spec.ts#calendar.invitation-add and calendar.join-invitation with calendar.invitation-accept, calendar.invitation-maybe, calendar.invitation-decline and calendar.invitation-reply',
    'mail-calendar.spec.ts#calendar.date-de, calendar.date-en and calendar.booking-markup require calendar.confirm-add and preserve the shared identity',
    'mail-calendar.spec.ts#calendar.exclude-junk and calendar.exclude-auth-fail suppress the same structured booking',
    'mail-calendar.spec.ts#calendar.join-event exposes the shared invitation destination in the calendar editor'
  ]
  const device = [
    'android-invite.device.ts#Android accepts, changes to maybe and declines a meeting with three exact replies and confirmed calendar removal and blocks another reply when IMAP is down',
    'android-invite.device.ts#Android adds a German date, an English date and a structured booking only after confirmation',
    'android-invite.device.ts#Android excludes Junk and failed senders, revokes a preview on lock and confirms meeting links in mail and calendar',
    'android-invite.device.ts#Android keeps a reply blocked across a process restart after a missing SMTP acknowledgement'
  ]
  const offline = features.find(f => f.id === 'offline.live-rsvp')
  assert.equal(offline.linux, 'offline-invitation.spec.ts#a live invitation loses its actions when IMAP stops and its copy cannot send a reply or change the reachable calendar')
  assert.equal(offline.android, 'org.schwier.leoposta.InviteConfirmTest.losingTheOriginalAtConfirmationStopsMailAndCalendarBeforeEitherIsSubmitted')
  assert.equal(offline.androidDevice, device[0])
  assert.ok(offline.partial && !('equivalent' in offline))
  for (const [name, desktop, phone, android, extra] of [
    ['invitation-accept', 0, 0, 'InviteCalendarTest.anInvitationBecomesAPersonalCopyNotAServerSideSchedulingRequest', []],
    ['invitation-maybe', 0, 0, 'InviteDeliveryTest.uncertainReplySurvivesReopeningAndOnlyAnExplicitReviewCanClearIt', [3]],
    ['invitation-decline', 0, 0, 'InviteCalendarTest.onlyAHigherRevisionMayReplaceTheExactUntouchedCopyAndRemovalRequiresApproval', []],
    ['invitation-reply', 0, 0, 'InviteDeliveryTest.outboundContainsOneAddressOneCalendarAndNoCopiedMessageParts', [3]],
    ['invitation-add', 0, 2, 'DavLive.main.mailCalendar', [0]],
    ['booking-markup', 1, 1, 'MailAppointmentsTest.sharedExamples', []],
    ['date-de', 1, 1, 'MailAppointmentsTest.datesAndRanges', []],
    ['date-en', 1, 1, 'MailAppointmentsTest.defaultsAndInvalidZones', []],
    ['confirm-add', 1, 1, 'InviteCalendarTest.bookingIsCreateOnlyAndNoAddressOrMailBodyGoesIntoTheCalendar', [2]],
    ['exclude-junk', 2, 2, 'InvitationTest.noJunkTrashDraftsOrNegativeAuthenticationCanOfferActions', []],
    ['exclude-auth-fail', 2, 2, 'InvitationTest.noJunkTrashDraftsOrNegativeAuthenticationCanOfferActions', []],
    ['join-event', 3, 2, 'InviteCalendarTest.anInvitationBecomesAPersonalCopyNotAServerSideSchedulingRequest', []],
    ['join-invitation', 0, 0, 'InvitationTest.anInlineAndAttachedInvitationIdentifyTheExactOrganizerAndAttendee', []]
  ]) {
    const row = features.find(f => f.id === 'calendar.' + name)
    assert.equal(row.linux, linux[desktop], name)
    assert.equal(row.androidDevice, device[phone], name)
    assert.equal(row.android, android.startsWith('DavLive.') ? android : 'org.schwier.leoposta.' + android, name)
    assert.deepEqual(row.additionalDeviceTests ?? [], extra.map(i => device[i]), name)
    assert.ok(row.partial && !('equivalent' in row), name)
  }
  for (const file of ['tests/e2e-real/mail-calendar.spec.ts', 'tests/e2e-real/android-invite.device.ts',
    'server/lib/mailCalendarContract.test.js', 'android/app/src/test/java/org/schwier/leoposta/InvitationTest.kt']) {
    assert.ok(readFileSync(file, 'utf8').includes('docs/contracts/mail-calendar.json'), file)
  }
})

test('five calendar views require the shared server journey, device interactions and a separate lock and conflict case', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  const provider = 'calendar-views.spec.ts#Month, week, day, agenda and year show the shared calendar and an empty hour creates an event before moving and resizing another on Radicale'
  const device = 'android-agenda.device.ts#Android browses the five calendar views and creates, moves and resizes timed events through CalDAV'
  const conflict = 'android-agenda.device.ts#Android discards calendar previews on lock and protects a concurrent server edit'
  const original = 'calendar.spec.ts#discovers calendars; create, edit and delete a timed event on the server'
  for (const [mode, host] of [
    ['month', 'AgendaDatesTest.contractStartsOnMondayAndEndsAfterTheAdvertisedWindow'],
    ['week', 'AgendaProjectionTest.halfOpenGroupsReuseLanesAndClipOvernightSegments'],
    ['day', 'DavLive.main.Event'],
    ['agenda', 'AgendaDatesTest.contractStartsOnMondayAndEndsAfterTheAdvertisedWindow'],
    ['year', 'AgendaDatesTest.yearAndNavigationRespectLeapDaysAndRollover'],
    ['hourly-grid', 'AgendaProjectionTest.sharedDaysHaveExclusiveEndsAndMeetingsGetParallelLanes'],
    ['create-at-hour', 'AgendaShiftTest.oneHourCreationAndRolloverUseTheSameWireValues'],
    ['drag', 'AgendaShiftTest.sharedMoveAndResizeWriteOnlyDatesAndPreserveUnknownProperties'],
    ['resize', 'AgendaShiftTest.quarterHourSnappingRejectsInvalidScaleAndArithmeticOverflow'],
    ['multi-day', 'AgendaProjectionTest.sharedDaysHaveExclusiveEndsAndMeetingsGetParallelLanes']
  ]) {
    const id = 'calendar.' + mode
    const row = features.find(f => f.id === id)
    assert.equal(row.linux, mode === 'day' ? original : provider, id)
    assert.equal(row.android, mode === 'day' ? host : 'org.schwier.leoposta.' + host, id)
    assert.equal(row.androidDevice, device, id)
    assert.ok(row.partial && !('equivalent' in row), id)
    if (['drag', 'resize'].includes(mode)) assert.deepEqual(row.additionalDeviceTests, [conflict], id)
  }
  for (const file of ['tests/e2e-real/calendar-views.spec.ts', 'tests/e2e-real/android-agenda.device.ts',
    'src/__tests__/calendarViewsContract.test.ts', 'android/app/src/test/java/org/schwier/leoposta/AgendaDatesTest.kt']) {
    assert.ok(readFileSync(file, 'utf8').includes('docs/contracts/calendar-views.json'), file)
  }
})

test('offline DAV needs matching Linux fixtures, Android provider results and the locked device cases', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  const linux = 'offline-dav-shared.spec.ts#Offline contacts and tasks update in place while a concurrent calendar edit keeps both versions'
  const device = [
    'android-offline.device.ts#Android edits a contact offline and verifies a lost receipt without a second write',
    'android-offline.device.ts#Android keeps the local calendar edit and the concurrent server version until discard',
    'android-offline.device.ts#Android keeps an offline task edit across lock and removes only the local copy after upload',
    'android-offline.device.ts#Android protects offline copies from stale edits, different accounts, tampering and lock',
    'android-offline.device.ts#Android opens an offline copy during manual refresh and after a locked password check',
    'android-offline.device.ts#Android saves an offline task after unlock during a pending contact transfer'
  ]
  for (const [id, proof, journey] of [
    ['tasks.offline-existing', 'org.schwier.leoposta.OfflineDavBookTest.localEditsReplaceOnlyChangedFieldsAndRevertingClearsTheDraft', 2],
    ['offline.calendars', 'org.schwier.leoposta.OfflineDavBookTest.sharedExamplesPreserveParametersAndUnknownMetadataForEveryKind', 1],
    ['offline.tasks', 'DavLive.main.offline', 2],
    ['offline.contacts', 'org.schwier.leoposta.OfflineDavTransferTest.anInterruptedReplyLeavesVerificationOnDiskAndNoReplayAfterReload', 0],
    ['offline.conflicts', 'org.schwier.leoposta.OfflineDavTransferTest.aPreconditionFailureReadsTheOtherVersionAndLeavesTheLocalTextIntact', 1],
    ['offline.storage', 'org.schwier.leoposta.OfflineDavCodecTest.allDocumentKindsKeepTheirOriginalPropertiesAndLocalChanges', 0]
  ]) {
    const row = features.find(f => f.id === id)
    assert.equal(row.linux, linux, id)
    assert.equal(row.android, proof, id)
    assert.equal(row.androidDevice, device[journey], id)
    assert.ok(row.partial && !('equivalent' in row), id)
    if (id === 'offline.storage') assert.deepEqual(row.additionalDeviceTests, [
      device[3], device[4], device[5],
      'android-copies.device.ts#Android replaces three offline mail windows, excludes Archive and reads the saved folder after IMAP disconnects',
      'android-copies.device.ts#Android keeps the saved MIME message, headers and attachment after failure and never marks a missing body read'
    ])
  }
  for (const file of ['tests/e2e-real/offline-dav-shared.spec.ts', 'tests/e2e-real/android-offline.device.ts', 'android/integration/dav.mjs']) {
    assert.ok(readFileSync(file, 'utf8').includes('docs/contracts/dav-offline.json'))
  }
})

test('a default and a new task list each require a Linux and Android provider check plus the unlocked activity', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  const defaults = 'android-collections.device.ts#Android switches the default address book and event calendar and writes to the selected collections only'
  const tasks = 'android-collections.device.ts#Android switches task lists and creates a named VTODO collection without changing the event calendar'
  const books = 'dav-collections.spec.ts#reopened preferences route new contacts and events to the selected address book and calendar on Radicale'
  const lists = 'dav-collections.spec.ts#switching VTODO lists and creating a named list writes each task to its own folder and preserves the event calendar'
  for (const [id, linux, android, androidDevice] of [
    ['contacts.address-books', 'contacts.spec.ts#discovers address books, lists cards, creates / edits / deletes a contact on the server', 'DavLive.main.Contact', defaults],
    ['contacts.default-book', books, 'org.schwier.leoposta.DavSelectionTest.onlyASuccessfulReadOfTheChosenCollectionReplacesTheDefault', defaults],
    ['calendar.multiple', books, 'org.schwier.leoposta.DavDiscoveryTest.directLookupStopsAtTheSavedCollectionAndSwitchingFindsItsSiblings', defaults],
    ['calendar.default-calendar', books, 'org.schwier.leoposta.DavSelectionTest.aChangedLoginDuringTheReadOrBeforeCreationCannotBeReplaced', defaults],
    ['tasks.multiple-lists', lists, 'DavLive.main.collections', tasks],
    ['tasks.create-list', lists, 'org.schwier.leoposta.TaskListRequestTest.listNameIsDisplayTextOnOneNewVtodoFolder', tasks]
  ]) {
    const row = features.find(f => f.id === id)
    assert.equal(row.linux, linux, id)
    assert.equal(row.android, android, id)
    assert.equal(row.androidDevice, androidDevice, id)
    if (id === 'tasks.create-list') assert.deepEqual(row.additionalDeviceTests,
      ['android-collections.device.ts#Android locks after the first list is created and never replays the creation on unlock'])
    assert.ok(row.partial && !('equivalent' in row), id)
  }
  for (const file of ['dav-collections.spec.ts', 'android-collections.device.ts']) {
    assert.ok(readFileSync('tests/e2e-real/' + file, 'utf8').includes('docs/contracts/dav-selection.json'))
  }
})

test('inbox rules require shared header inputs, server state and the unlocked Android editor', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  const rules = features.filter(row => row.id.startsWith('rules.'))
  for (const [id, method] of [
    ['enabled-first', 'RulesTest.firstEnabledLiteralMatchOnly'],
    ['move', 'RuleConditionsTest.headerActionsMatchTheSharedLinuxExamples'],
    ['star', 'RuleConditionsTest.headerActionsMatchTheSharedLinuxExamples'],
    ['keyword', 'RuleConditionsTest.headerActionsMatchTheSharedLinuxExamples'],
    ['baseline', 'RulesTest.baselineNeverReplaysAndUidValidityMustMatch']
  ]) {
    const row = rules.find(r => r.id === 'rules.' + id)
    assert.equal(row.linux, 'inbox-rules.spec.ts#four inbox rules skip baseline and disabled mail, match exact header combinations once and preserve unread flags', id)
    assert.equal(row.android, 'org.schwier.leoposta.' + method, id)
    assert.equal(row.androidDevice, 'android-rules.device.ts#Android applies the first matching inbox rule to new mail only and respects a disabled refresh', id)
    assert.ok(row.partial, id)
  }
})

test('physical keyboard actions require both clients, native device results and the uncertainty guard', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  const { shortcuts } = JSON.parse(readFileSync('docs/contracts/mail-shortcuts.json'))
  const browse = 'android-keyboard.device.ts#Android keyboard navigation reads, stars, archives, deletes and moves only the intended messages'
  const compose = 'android-keyboard.device.ts#Android keyboard typing and Ctrl+Enter deliver a new message and a threaded reply exactly once'
  const bindings = [
    ['keyboard.palette', 'search.spec.ts#Ctrl+K opens it; "go to" a custom and a special folder; Escape closes', 'KeyboardListTest.pendingFoldersCannotSilentlyReplaceAChosenMessage'],
    ['keyboard.search', 'navigation.spec.ts#j/k and arrows move through the list and open messages; Escape closes; / focuses search', 'MailShortcutTest.searchKeepsTypingAndEditingKeys'],
    ['keyboard.preferences', 'native-ui.spec.ts#main menu: Preferences, Keyboard Shortcuts and About open from the menu and by key; mail keys stay inside the dialogs', 'MailShortcutTest.allContractBindingsDispatchInOrder'],
    ['keyboard.shortcuts', 'search.spec.ts#\'?\' opens the Keyboard Shortcuts window (the palette keeps Ctrl+K); in a text field \'?\' is just typed', 'MailShortcutTest.germanHelpMatchesEveryContractRow'],
    ['keyboard.menu', 'native-ui.spec.ts#main menu: Preferences, Keyboard Shortcuts and About open from the menu and by key; mail keys stay inside the dialogs', 'MailShortcutTest.allContractBindingsDispatchInOrder'],
    ['keyboard.compose', 'keyboard-mail.spec.ts#N and R accept ordinary typing and Ctrl+Enter delivers one new message and one threaded reply', 'MailShortcutTest.allContractBindingsDispatchInOrder'],
    ['keyboard.navigate', 'navigation.spec.ts#j/k and arrows move through the list and open messages; Escape closes; / focuses search', 'KeyboardListTest.listAndReaderShareFilteredOrderAndWrapOnlyDisplayedRows'],
    ['keyboard.extend-selection', 'keyboard-mail.spec.ts#Shift+ArrowDown and Shift+ArrowUp extend selection and S stars only the selected IMAP messages', 'KeyboardListTest.arrowSelectionCanExpandShrinkAndStopAtBothEdges'],
    ['keyboard.reply', 'keyboard-mail.spec.ts#N and R accept ordinary typing and Ctrl+Enter delivers one new message and one threaded reply', 'MailShortcutTest.allContractBindingsDispatchInOrder'],
    ['keyboard.archive', 'actions.spec.ts#keyboard a archives and d deletes the open message', 'KeyboardListTest.selectedCommandsUseCurrentRowsAndKeepDestructiveActionsOutOfBatchKeys'],
    ['keyboard.delete', 'actions.spec.ts#keyboard a archives and d deletes the open message', 'MailShortcutTest.allContractBindingsDispatchInOrder'],
    ['keyboard.star', 'actions.spec.ts#keyboard: s stars, u toggles read, on the open message', 'KeyboardListTest.selectedCommandsUseCurrentRowsAndKeepDestructiveActionsOutOfBatchKeys'],
    ['keyboard.read', 'actions.spec.ts#keyboard: s stars, u toggles read, on the open message', 'KeyboardListTest.selectedCommandsUseCurrentRowsAndKeepDestructiveActionsOutOfBatchKeys'],
    ['keyboard.move', 'actions.spec.ts#Move to… a nested folder via context menu, toolbar and keyboard', 'MailShortcutTest.allContractBindingsDispatchInOrder'],
    ['keyboard.send', 'keyboard-mail.spec.ts#N and R accept ordinary typing and Ctrl+Enter delivers one new message and one threaded reply', 'MailShortcutTest.draftAcceptsOnlyEscapeAndExplicitSend'],
    ['keyboard.escape', 'keyboard-dialogs.spec.ts#a dialog owns the keyboard: mail shortcuts do nothing behind it, and Escape closes it', 'MailShortcutTest.searchKeepsTypingAndEditingKeys'],
    ['search.to', 'keyboard-mail.spec.ts#slash finds a To recipient without matching Cc and the palette runs a filtered command', 'Delivery.main'],
    ['search.commands', 'keyboard-mail.spec.ts#slash finds a To recipient without matching Cc and the palette runs a filtered command', 'KeyboardListTest.paletteIncludesOnlyMatchingCommandsDistinctFoldersAndFortyLoadedLetters'],
    ['search.folders', 'search.spec.ts#Ctrl+K opens it; "go to" a custom and a special folder; Escape closes', 'KeyboardListTest.paletteIncludesOnlyMatchingCommandsDistinctFoldersAndFortyLoadedLetters']
  ]
  assert.deepEqual(bindings.filter(([id]) => id.startsWith('keyboard.')).map(([id]) => id).sort(),
    [...new Set(shortcuts.map(binding => binding.id))].sort())
  for (const [id, linux, method] of bindings) {
    const row = features.find(f => f.id === id)
    assert.equal(row.linux, linux, id)
    assert.equal(row.android, method === 'Delivery.main' ? method : 'org.schwier.leoposta.' + method, id)
    assert.equal(row.androidDevice, ['keyboard.compose', 'keyboard.reply', 'keyboard.send'].includes(id) ? compose : browse, id)
    assert.ok(!('equivalent' in row), id)
    if (id === 'keyboard.send') assert.deepEqual(row.additionalDeviceTests,
      ['android-recovery.device.ts#Android delivers To, Cc and Bcc once and keeps a lost SMTP confirmation blocked after restart'])
  }
  assert.equal(features.find(f => f.id === 'search.loaded-messages').androidDevice, browse)
  for (const name of ['resize', 'large-steps', 'limits', 'divider-focus', 'persist-width']) {
    const row = features.find(f => f.id === 'keyboard.' + name)
    assert.equal(row.android, null)
    assert.equal(row.review, null)
    assert.ok(!row.androidDevice)
  }
})

test('task details link to calendar writes, the editor, steps and actual stale versions', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  const weekly = 'tasks.spec.ts#completing an imported weekly task keeps its details and reminder and reopens its completed step'
  const external = 'tasks.spec.ts#a task from another app keeps its own properties, is completed, and a change made elsewhere is not overwritten'
  for (const [id, linux, android] of [
    ['two-way', 'tasks.spec.ts#a list, a repeating task with a step and a reminder are stored as VTODO and completing moves to the next date', 'DavLive.main.taskDetails'],
    ['due', weekly, 'org.schwier.leoposta.DavEditTest.taskDatesAndCompletion'],
    ['steps', weekly, 'org.schwier.leoposta.TaskStepsTest.advancingOnlyReopensCompletedDirectStepsFromTheSnapshot'],
    ['recurrence', weekly, 'org.schwier.leoposta.TaskDetailsTest.completingAnOccurrenceOnTheWireMatchesTheSharedLinuxContract'],
    ['reminders', weekly, 'org.schwier.leoposta.TaskDetailsTest.endRemindersAreExplicitAndAdvancedAlarmsStayUntouched'],
    ['notes', external, 'org.schwier.leoposta.TaskDetailsTest.editingOnlyNotesPreservesEvenConflictingCompletionMetadata'],
    ['preserve-properties', external, 'org.schwier.leoposta.TaskDetailsTest.advancedRulesAllowTextChangesButNeverSilentCompletionOrLoss'],
    ['version-check', 'tasks.spec.ts#a task changed elsewhere since it was read is left as it is', 'DavLive.main.Task']
  ]) {
    const row = features.find(f => f.id === 'tasks.' + id)
    assert.equal(row.linux, linux, id)
    assert.equal(row.android, android, id)
    assert.equal(row.androidDevice, 'android-tasks.device.ts#Android advances a weekly task, reopens and adds steps, changes an end reminder and keeps a concurrent edit', id)
    if (id === 'steps') assert.deepEqual(row.additionalDeviceTests, [
      'android-tasks.device.ts#Android locks after the parent deletion, leaves the step untouched and requires review after unlock'
    ])
  }
})

test('mail participants, exact folder routing and both creation paths have matching device journeys', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  for (const [id, linux, method] of [
    ['mail-participants', 'contact-mail.spec.ts#contact mail matches exact From, To, Cc and Bcc across addresses and marks only the opened folder UID read', 'ContactMailTest.exactMailbox'],
    ['folder-scope', 'contact-mail.spec.ts#all mail with a contact is listed across folders and opens in its folder', 'ContactMailTest.virtualCopiesOnly'],
    ['exclude-junk-trash', 'contact-mail.spec.ts#contact mail matches exact From, To, Cc and Bcc across addresses and marks only the opened folder UID read', 'ContactMailTest.folderRules'],
    ['add-sender', 'contact-from-message.spec.ts#the sender and a recipient of an open message are added to the contacts', 'CorrespondentsTest.readerOffersOnlyPeopleFromCurrentMessage'],
    ['add-recipient', 'contact-from-message.spec.ts#the sender and a recipient of an open message are added to the contacts', 'CorrespondentsTest.orderedDistinctPeopleFromVisibleHeadersOnly']
  ]) {
    const row = features.find(f => f.id === 'contacts.' + id)
    assert.equal(row.linux, linux)
    assert.equal(row.androidDevice, 'android-addresses.device.ts#Android saves sender and Cc, declines a duplicate and opens only the selected contact mail in Archive')
    assert.equal(row.android, 'org.schwier.leoposta.' + method)
  }
})

test('contact evidence requires the native CardDAV editor, image selection and conflict checks', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  for (const [id, method] of [
    ['contacts.phones', 'groupedRowsKeepTheirSlotsAndUriPrefixes'],
    ['contacts.birthday', 'unsupportedBirthdaySurvivesButNewInvalidDatesFail'],
    ['contacts.photo', 'sharedExamples']
  ]) {
    const row = features.find(f => f.id === id)
    assert.equal(row.linux, 'contact-fields.spec.ts#a contact keeps several addresses and numbers, a birthday and a photo on the server')
    assert.equal(row.androidDevice, 'android-contact-fields.device.ts#Android saves two addresses, numbers, a birthday and photo and refuses a stale contact edit')
    assert.equal(row.android, 'org.schwier.leoposta.ContactCardTest.' + method)
    assert.ok(row.partial)
  }
})

test('reader, editor and connection checks keep their separate UI and provider evidence', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  const local = 'android-local.device.ts#Android checks protected drafts, offline mail and persisted delivery jobs on the device'
  const disconnected = 'offline-read.spec.ts#offline mail stays readable when a live conversation and a snooze cannot reach IMAP'
  const rules = features.find(f => f.id === 'rules.enabled-first')
  const cases = [
    ['reader.image-preview', 'reading.spec.ts#a local PNG opens with its original dimensions and pixels and closes', 'ReaderParityTest.previewsRequireKnownContentAndBoundDimensions'],
    ['conversation.opt-in', 'conversation.spec.ts#conversation view stays off until enabled in General and remains on after reload', 'ReaderParityTest.threadUsesExactIdsAndKeepsCurrentWhenLimited'],
    ['compose.render-markdown', 'formatted-paste.spec.ts#reply asks before rendering Markdown and keeps the original and the thread', 'RichTextTest.formattingIsOptInAndOriginalTextRemainsAvailable'],
    ['compose.cancel-paste', 'formatted-paste.spec.ts#closing the Markdown prompt preserves the selected text and sends the original text'],
    ['privacy.simplified-view', "privacy-view.spec.ts#simplified view: the mail's colours and hidden text are gone, \"Show Original Formatting\" brings the original for this mail; switched off mail shows as sent"],
    ['offline.live-conversation', disconnected],
    ['offline.live-snooze', disconnected],
    ['app.system-theme', 'native-ui.spec.ts#GNOME skin follows the system dark style']
  ]
  for (const [id, linux, method] of cases) {
    const row = features.find(f => f.id === id)
    assert.equal(row.linux, linux, id)
    assert.equal(row.androidDevice, local, id)
    if (method) assert.equal(row.android, 'org.schwier.leoposta.' + method, id)
    assert.ok(row.partial, id)
  }
  const certificate = features.find(f => f.id === 'smime.import-pkcs12')
  assert.equal(certificate.linux, features.find(f => f.id === 'smime.trust-chain').linux)
  assert.equal(certificate.android, 'org.schwier.leoposta.SmimeTest.noAutomaticTrustOrAddressSubstitution')
  assert.ok(certificate.partial)
  const settings = features.find(f => f.id === 'app.rules')
  assert.equal(settings.linux, rules.linux)
  assert.equal(settings.androidDevice, rules.androidDevice)
  assert.equal(settings.android, rules.android)
})

test('chosen-folder notifications require the original, registration and recovery journeys', async () => {
  const { readFileSync } = await import('node:fs')
  const { deviceEvidence } = await import('./android-parity-run.js')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  const row = features.find(f => f.id === 'notify.account-folders')
  const primary = 'android-alerts.device.ts#Android opens the chosen folder of another account from a private IDLE notification without reading the mail'
  const local = 'android-local.device.ts#Android checks protected drafts, offline mail and persisted delivery jobs on the device'
  const recovery = 'android-alerts.device.ts#Android restores background IMAP IDLE on a new connection before notifying for the chosen folder'
  const sha = 'a'.repeat(40)
  function report(ids) {
    return {
      config: { metadata: { revision: sha } }, errors: [],
      suites: ids.map(id => {
        const [file, title] = id.split('#')
        return { file, specs: [{ title, tests: [{ projectName: 'android-device', expectedStatus: 'passed',
          results: [{ status: 'passed' }] }] }] }
      })
    }
  }
  assert.equal(row.androidDevice, primary)
  assert.ok(row.partial)
  assert.throws(() => deviceEvidence(report([primary, local]), [row], sha), /mapped androidDevice case did not run/)
  assert.throws(() => deviceEvidence(report([primary, recovery]), [row], sha), /mapped androidDevice case did not run/)
  assert.throws(() => deviceEvidence(report([local, recovery]), [row], sha), /mapped androidDevice case did not run/)
  assert.equal(deviceEvidence(report([primary, local, recovery]), [row], sha).cases.length, 3)
})

test('notification coverage requires the live permission and private folder journeys', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  for (const [id, title, method] of [
    ['notify.account-folders',
      'Android opens the chosen folder of another account from a private IDLE notification without reading the mail',
      'resolveOnlyCurrentUniqueSelections'],
    ['notify.opt-in', 'Android keeps monitoring off when the system has blocked notifications',
      'unavailableMonitoringCannotResolveAFolder']
  ]) {
    const row = features.find(f => f.id === id)
    assert.ok(row.linux.startsWith('new-mail-notification.spec.ts#'))
    assert.equal(row.androidDevice, 'android-alerts.device.ts#' + title)
    assert.equal(row.android, 'org.schwier.leoposta.MailAlertTest.' + method)
    assert.ok(row.partial)
  }
})

test('reader, composition, search and mailbox checks distinguish Android host tests from UI evidence', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  for (const [ids, file, method] of [
    [['reader.route'], 'native-ui', 'ReaderParityTest.showsOnlyLocalCidBindingsAndReceivedTrace'],
    [['search.subject', 'search.sender'], 'search', 'ScreensTest.searchMatchesEitherField'],
    [['compose.bold', 'compose.italic', 'compose.lists', 'compose.rich-text'], 'format-bar',
      'RichTextTest.formattingIsOptInAndOriginalTextRemainsAvailable'],
    [['compose.paste-text'], 'formatted-paste', 'RichEditorTest.pasteAsPlainProtectsMarkdownAndFormattingCanBeRemoved'],
    [['compose.plain-part'], 'formatted-paste', 'RichTextTest.formattingIsOptInAndOriginalTextRemainsAvailable'],
    [['list.unread', 'list.star'], 'reading', 'Delivery.main'],
    [['folder.special'], 'folders', 'Delivery.main']
  ]) {
    for (const id of ids) {
      const row = features.find(f => f.id === id)
      assert.equal(row.linux?.split('#')[0], file + '.spec.ts', id)
      assert.equal(row.android, method === 'Delivery.main' ? method : 'org.schwier.leoposta.' + method, id)
      assert.ok(row.partial, id + ' host evidence must state its limitation')
    }
  }
})

test('multi-account actions pair the two live equal-UID journeys and keep limits visible', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  const byId = new Map(features.map(row => [row.id, row]))
  const linux = 'unified-inbox.spec.ts#All Inboxes applies read and unread to both selected accounts with equal UIDs and keeps stars local'
  const device = 'android-inboxes.device.ts#Android All Inboxes keeps equal UIDs separate when starring the older message and reading the newer one'
  for (const id of ['account.multiple', 'list.multi-select', 'combined.newest-first', 'combined.account-colours',
    'combined.action-routing', 'combined.disable-search', 'combined.disable-drag']) {
    const row = byId.get(id)
    assert.equal(row.linux, linux, id)
    assert.equal(row.androidDevice, device, id)
    if (['list.multi-select', 'combined.newest-first', 'combined.action-routing', 'combined.disable-drag'].includes(id)) {
      assert.ok(row.partial, id)
    }
  }
  const settings = byId.get('app.account-settings')
  assert.equal(settings.linux, 'settings-export.spec.ts#duplicate accounts keep the first name and colour after confirmation')
  assert.equal(settings.android, 'org.schwier.leoposta.AccountColorTest.duplicateSettingsUseTheFirstSupportedAccount')
  assert.ok(settings.partial)
})

test('native immediate delivery and recovery use the real launcher alongside the existing provider evidence', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  const journey = 'android-recovery.device.ts#Android delivers To, Cc and Bcc once and keeps a lost SMTP confirmation blocked after restart'
  for (const id of ['compose.cc', 'compose.bcc', 'send.immediate', 'send.disable-undo', 'send.uncertain-no-retry']) {
    const row = features.find(f => f.id === id)
    assert.ok(row.linux, id)
    assert.equal(row.androidDevice, journey, id)
    if (id !== 'send.disable-undo') assert.equal(row.android, 'Delivery.main', id)
    assert.ok(!row.pendingDevice, id)
  }
  const blocked = features.find(f => f.id === 'send.uncertain-no-retry')
  assert.match(blocked.partial, /retry/i)
})

test('manual resend requires the same outbound ID on both platforms and a separate native decision', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  const contract = JSON.parse(readFileSync('docs/contracts/manual-resend.json'))
  assert.deepEqual(contract, {
    id: 'send.manual-resend', confirmation: 'missing-after-acceptance',
    beforeDecision: 1, afterExplicitResend: 2, sameMessageId: true, replyIdSeparate: true
  })
  const row = features.find(f => f.id === contract.id)
  assert.equal(row.linux, 'send-reliability.spec.ts#Compose says the mail may be out, sends nothing by itself, and repeats it with the same Message-ID on request')
  assert.equal(row.android, 'org.schwier.leoposta.SubmissionTest.onlyAnExplicitlyReviewedUnchangedMessageCanReuseItsOutboundId')
  assert.equal(row.androidDevice, 'android-recovery.device.ts#Android unlocks an unconfirmed draft after restart and resends only on a separate Send with the same Message-ID')
  assert.ok(row.partial && !('equivalent' in row))
  for (const proof of [row.linux, row.androidDevice]) {
    const source = readFileSync('tests/e2e-real/' + proof.split('#')[0], 'utf8')
    assert.ok(source.includes('docs/contracts/manual-resend.json'))
    assert.ok(source.includes(proof.split('#')[1]))
  }
})

test('normalizes only actual passing desktop results, rejecting failures, skips, retries and wrong projects', () => {
  assert.deepEqual(desktopCases(make('passed')), [{ id: 'one.spec.ts#works', status: 'passed' }])
  for (const statuses of [['failed'], ['skipped'], [], ['failed', 'passed']]) {
    assert.equal(desktopCases(make(...statuses))[0].status, 'failed')
  }
  const wrong = make('passed')
  wrong.suites[0].suites[0].specs[0].tests[0].projectName = 'pwa'
  assert.throws(() => desktopCases(wrong))
  assert.throws(() => desktopCases({ ...make('passed'), errors: [{}] }))
})

test('JUnit cases use the class and method, never the suite result or device name', () => {
  const cases = gradleCases(['<testsuite><testcase classname="a.B" name="one"/><testcase classname="a.B" name="two"><skipped/></testcase><testcase classname="a.B" name="three"><failure/></testcase></testsuite>'])
  assert.deepEqual(cases.map(c => c.status), ['passed', 'failed', 'failed'])
  assert.equal(cases[0].id, 'a.B.one')
  assert.throws(() => gradleCases(['<testsuite><testcase>']))
})

test('integration proof requires every layout and completion marker', () => {
  assert.throws(() => integrationCases({ slash: '', dot: '', dav: '' }))
  const line = 'PASS: IMAP IDLE, TLS delivery, Sent copy, read, star, download'
  assert.throws(() => integrationCases({ slash: line, dot: '', dav: '' }))
})

test('runner selects mapped filenames and literal titles only, and rejects a different checkout', () => {
  const args = desktopArgs([{ linux: 'one.spec.ts#a (literal) + a?' }, { linux: null }])
  assert.ok(args.includes('--project=desktop'))
  assert.ok(args.includes('one.spec.ts'))
  const filter = new RegExp(args[args.indexOf('--grep') + 1])
  assert.ok(filter.test('desktop one.spec.ts a (literal) + a?'))
  assert.ok(!filter.test('desktop one.spec.ts a literal'))
  assert.throws(() => verifyRevision('a'.repeat(40), 'b'.repeat(40)))
})
function declaresTest(spec, title) {
  const starts = ["'", '"'].map(q => 'test(' + q + title.replaceAll('\\', '\\\\').replaceAll(q, '\\' + q) + q + ',')
  return spec.split('\n').some(line => starts.some(start => line.trimStart().startsWith(start)))
}

test('the catalogue recognizes literal titles in both quote styles and rejects unrelated substrings', () => {
  const title = "What does '?' mean?"
  assert.ok(declaresTest('  test("What does \'?\' mean?", async () => {})', title))
  assert.ok(declaresTest("test('What does \\'?\\' mean?', async () => {})", title))
  assert.ok(!declaresTest('test("What does \'?\' mean? and more", async () => {})', title))
  assert.ok(!declaresTest('expect("What does \'?\' mean?", unrelated)', title))
})

test('catalogue selects actual Linux fixtures and JVM classes, scoped host runs do not establish device parity', async () => {
  const { readFileSync, readdirSync } = await import('node:fs')
  const { check } = await import('./android-parity.js')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  const unitDir = 'android/app/src/test/java/org/schwier/leoposta'
  const source = readdirSync(unitDir).filter(name => name.endsWith('.kt'))
    .map(name => readFileSync(unitDir + '/' + name, 'utf8')).join('\n')
  for (const { linux, android } of features) {
    if (linux) {
      const [file, ...title] = linux.split('#')
      const spec = readFileSync('tests/e2e-real/' + file, 'utf8')
      assert.ok(declaresTest(spec, title.join('#')), linux)
    }
    if (!android) continue
    if (android === 'Delivery.main') {
      assert.match(readFileSync('android/integration/Delivery.java', 'utf8'), /static void main/)
    } else if (android === 'DavLive.main.mailCalendar') {
      const fixture = readFileSync('android/integration/davLive.java', 'utf8')
      assert.ok(fixture.includes('private static void mailCalendar(Dav dav, DavLogin login)'))
      assert.ok(fixture.split('public static void main(')[1].includes('mailCalendar(dav, login);'))
      assert.ok(fixture.includes('Mail calendar personal copy, conditional update, removal and independent edit passed'))
    } else if (android === 'DavLive.main.offline') {
      const fixture = readFileSync('android/integration/davLive.java', 'utf8')
      assert.match(fixture, /private static void offline\(Dav dav, String\[\] values\)/)
      assert.match(fixture.split('public static void main(')[1], /offline\(dav, args\);/)
      assert.ok(fixture.includes('Offline contact receipt, concurrent calendar edit and conditional task update passed'))
    } else if (android === 'DavLive.main.collections') {
      const fixture = readFileSync('android/integration/davLive.java', 'utf8')
      assert.match(fixture, /private static void collections\(Dav dav\)/)
      assert.match(fixture.split('public static void main(')[1], /collections\(dav\);/)
      assert.ok(fixture.includes('Calendar homes, task-list creation and independent collection selection passed'))
      assert.match(readFileSync('android/integration/dav.mjs', 'utf8'), /attempts\.MKCALENDAR !== 1/)
    } else if (android === 'DavLive.main.taskDetails') {
      const fixture = readFileSync('android/integration/davLive.java', 'utf8')
      assert.match(fixture, /private static void taskDetails\(Dav dav, DavLogin login\)/)
      assert.match(fixture.split('public static void main(')[1], /if \(kind == DavKind\.Task\) taskDetails\(dav, login\);/)
      assert.ok(fixture.includes('Weekly task advancement, step reopening, reminder and stale write checks passed'))
    } else if (android.startsWith('DavLive.main.')) {
      assert.ok(readFileSync('android/integration/davLive.java', 'utf8').includes('case ' + android.split('.').at(-1)))
    } else {
      const [name, method] = android.split('.').slice(-2)
      const fixture = source.split('class ' + name + ' ')[1]?.split('\nclass ')[0]
      assert.ok(fixture?.includes('fun ' + method + '('), android)
    }
  }
  const both = features.filter(f => f.linux && f.android)
  assert.ok(both.length > 10)
  const sha = 'a'.repeat(40)
  const host = { sha, device: false, cases: [{ id: 'B', status: 'passed' }] }
  const desktop = { sha, cases: [{ id: 'A', status: 'passed' }] }
  assert.ok(check([{ id: 'one', linux: 'A', android: 'B' }], desktop, host, sha)
    .some(message => message.includes('device')))
})
test('new mappings must run even in informational mode; passing a suite cannot replace a missing method', async () => {
  const { requireMappedCases } = await import('./android-parity-run.js')
  const rows = [{ id: 'm', linux: 'a', android: 'b' }, { id: 'gap', linux: null, android: null }]
  const result = id => ({ id, status: 'passed' })
  assert.throws(() => requireMappedCases(rows, { linux: [result('a')], android: [result('x')] }))
  assert.throws(() => requireMappedCases(rows, { linux: [result('a')], android: [result('b'), result('b')] }))
  assert.doesNotThrow(() => requireMappedCases(rows, { linux: [result('a')], android: [result('b')] }))
})

test('real provider assertions include negative TLS validation and per-type DAV checks', () => {
  const lines = [
    'PASS: certificate name mismatch rejected',
    'PASS: STARTTLS for submission and IMAP filing',
    'PASS: configured sender alias delivered',
    'PASS: UID mapping, partial read, bulk star, reversible archive',
    'PASS: folder create/rename/delete, unread, move, archive, search, trash',
    'PASS: IMAP IDLE, TLS delivery, Sent copy, read, star, download',
    'PASS: IMAP rejected the untrusted test certificate',
    'PASS: SMTP rejected the untrusted test certificate',
    'PASS: SMTP refusal, lost acknowledgement and missing Sent folder',
    'PASS: lock during IMAP filing keeps one reply without starting APPEND',
    'PASS: attachment limits, eight files totaling 1 MiB and Unicode body',
    'PASS: valid reply threading and no duplicate deliveries',
    'PASS: deliberate resend keeps the same outbound Message-ID and separate reply headers',
    'PASS: offline copy uses delivery dates in three zones and keeps the source unread',
    'PASS: mailbox order starts at either end without changing identities or flags',
    'PASS: exact contact mail across folders, private sent copy and unread state',
    'PASS: IMAP search refusal reported for the affected folder only',
    'PASS: folder search matches To and reports rejection without local fallback'
  ]
  const output = {
    slash: lines.join('\n'), dot: lines.join('\n'),
    dav: [
      ...['Contact', 'Event', 'Task'].map(kind => kind + ' create, edit, stale deletion rejection and delete passed'),
      ...['Contact', 'Event'].map(kind => kind + ' live file import, re-export and duplicate prevention passed'),
      'Contact photo, multiple values, birthday and conflict checks passed',
      'Weekly task advancement, step reopening, reminder and stale write checks passed',
      'Calendar homes, task-list creation and independent collection selection passed',
      'Mail calendar personal copy, conditional update, removal and independent edit passed',
      'Offline contact receipt, concurrent calendar edit and conditional task update passed',
      'Conditional DAV writes stop on HTTP 503 with Retry-After zero'
    ].join('\n')
  }
  for (const layout of ['slash', 'dot']) {
    assert.throws(() => integrationCases({ ...output, [layout]: lines.slice(0, -1).join('\n') }))
    const missingOrder = lines.filter(line => line !== 'PASS: mailbox order starts at either end without changing identities or flags')
    assert.throws(() => integrationCases({ ...output, [layout]: missingOrder.join('\n') }), /Missing Delivery assertions/)
    const missingResend = lines.filter(line => !line.startsWith('PASS: deliberate resend'))
    assert.throws(() => integrationCases({ ...output, [layout]: missingResend.join('\n') }), /Missing Delivery assertions/)
    const incomplete = lines.filter(line => !line.startsWith('PASS: offline copy uses delivery dates'))
    assert.throws(() => integrationCases({ ...output, [layout]: incomplete.join('\n') }), /Missing Delivery assertions/)
  }
  const cases = integrationCases(output)
  assert.equal(cases.length, 11)
  assert.ok(cases.some(row => row.id === 'DavLive.main.mailCalendar' && row.status === 'passed'))
  assert.throws(() => integrationCases({ ...output, dav: output.dav.replace('Mail calendar personal', 'Partial calendar personal') }), /Missing Radicale assertions/)
  assert.ok(cases.some(row => row.id === 'DavLive.main.offline' && row.status === 'passed'))
  assert.throws(() => integrationCases({ ...output, dav: output.dav.replace('Offline contact', 'Partial contact') }), /Missing Radicale assertions/)
  assert.ok(cases.some(row => row.id === 'DavLive.main.collections' && row.status === 'passed'))
  assert.throws(() => integrationCases({ ...output, dav: output.dav.replace('Calendar homes', 'Partial calendar homes') }), /Missing Radicale assertions/)
  assert.ok(cases.some(row => row.id === 'DavLive.main.taskDetails' && row.status === 'passed'))
  assert.throws(() => integrationCases({ ...output, dav: output.dav.replace('Weekly task', 'Partial weekly task') }), /Missing Radicale assertions/)
  assert.ok(cases.some(row => row.id === 'DavLive.main.contactFields' && row.status === 'passed'))
  for (const kind of ['Contact', 'Event']) {
    assert.ok(cases.some(row => row.id === 'DavLive.main.files.' + kind && row.status === 'passed'))
  }
  for (const marker of output.dav.split('\n')) {
    assert.throws(() => integrationCases({ ...output, dav: output.dav.replace(marker, '') }), /Missing Radicale assertions/)
  }
  assert.throws(() => integrationCases({ ...output, dot: lines.slice(1).join('\n') }))
  for (const layout of ['slash', 'dot']) {
    for (const marker of lines) {
      const partial = { ...output, [layout]: output[layout].replace(marker, '') }
      assert.throws(() => integrationCases(partial), /Missing Delivery assertions/, layout + ' ' + marker)
    }
  }
  assert.throws(() => integrationCases({ ...output, dav: output.dav.split('\n')[0] }))
})

test('device results must be from the named Android project on this revision and cover every mapping exactly once', async () => {
  const { deviceEvidence } = await import('./android-parity-run.js')
  const sha = 'a'.repeat(40)
  const id = 'journey.device.ts#test notification'
  const requested = [{ id: 'm', androidDevice: id }, { id: 'n', androidDevice: id }, { id: 'o', android: 'host' }]
  const report = (...statuses) => ({
    config: { metadata: { revision: sha } },
    errors: [],
    suites: [{ file: 'journey.device.ts', specs: [{
      title: 'test notification', tests: [{ projectName: 'android-device', expectedStatus: 'passed',
        results: statuses.map(status => ({ status })) }]
    }] }]
  })
  const passed = report('passed')
  assert.deepEqual(deviceEvidence(passed, requested, sha), { sha, cases: [{ id, status: 'passed' }] })
  const extended = [{ ...requested[0], additionalDeviceTests: ['journey.device.ts#open document'] }]
  assert.throws(() => deviceEvidence(passed, extended, sha), /did not run/)
  const more = report('passed')
  const specs = more.suites[0].specs
  specs.push({ ...specs[0], title: 'open document' })
  assert.equal(deviceEvidence(more, extended, sha).cases.length, 2)
  assert.throws(() => deviceEvidence(passed, [{ ...requested[0], additionalDeviceTests: [id] }], sha))
  assert.throws(() => deviceEvidence(passed, requested, 'b'.repeat(40)), /revision/)
  assert.throws(() => deviceEvidence({ ...passed, config: {} }, requested, sha), /revision/)
  assert.throws(() => deviceEvidence({ ...passed, suites: [] }, requested, sha))
  assert.throws(() => deviceEvidence({ ...passed, errors: [{}] }, requested, sha))
  assert.throws(() => deviceEvidence({ ...passed, suites: [...passed.suites, ...passed.suites] }, requested, sha))
  assert.throws(() => deviceEvidence(passed, [{ id: 'z', androidDevice: 'other' }], sha))
  assert.throws(() => deviceEvidence(passed, [], sha))
  for (const states of [['skipped'], ['failed'], ['failed', 'passed'], []]) {
    assert.throws(() => deviceEvidence(report(...states), requested, sha))
  }
  const foreign = report('passed')
  foreign.suites[0].specs[0].tests[0].projectName = 'desktop'
  assert.throws(() => deviceEvidence(foreign, requested, sha), /project/)
})

test('DAV file exchange pairs imports, exports and live changes with host and device evidence', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  for (const [area, kind, extension] of [['contacts', 'Contact', 'vcf'], ['calendar', 'Event', 'ics']]) {
    const mapped = new Set()
    for (const action of ['import-' + extension, 'export-' + extension, 'live-export']) {
      const feature = features.find(f => f.id === area + '.' + action)
      assert.equal(feature.android, 'DavLive.main.files.' + kind)
      assert.match(feature.androidDevice, /^android-dav\.device\.ts#/)
      assert.deepEqual(feature.additionalDeviceTests, [kind === 'Contact' ?
        'android-documents.device.ts#Android opens a real VCF, stays locked after cancellation and exports a fresh address book through DocumentsUI' :
        'android-documents.device.ts#Android opens a real ICS and exports the latest calendar through DocumentsUI after system confirmation'])
      assert.ok(feature.linux && feature.partial)
      mapped.add(feature.linux)
    }
    assert.equal(mapped.size, 3)
  }
})

test('launcher and submission failures have concrete desktop counterparts and retain their actual Android scope', async () => {
  const { readFileSync } = await import('node:fs')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  const find = id => features.find(row => row.id === id)
  for (const id of ['account.add-manually', 'notify.arrival']) {
    const row = find(id)
    assert.ok(row.linux && row.androidDevice, id)
  }
  for (const { androidDevice } of features.filter(row => 'androidDevice' in row)) {
    const [file, ...title] = androidDevice.split('#')
    assert.match(file, /^[a-z0-9-]+\.device\.ts$/)
    assert.ok(title.join('#').trim())
    assert.ok(readFileSync('tests/e2e-real/' + file, 'utf8').includes(title.join('#')), androidDevice)
  }
  for (const id of ['send.uncertain-no-retry', 'send.missing-sent-warning']) {
    const row = find(id)
    assert.match(row.linux, /^send-reliability\.spec\.ts#/)
    assert.equal(row.android, 'Delivery.main')
    assert.ok(row.partial)
  }
})
