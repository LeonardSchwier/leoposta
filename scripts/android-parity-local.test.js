import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { deviceStorageTests, verifyStorageResults } from './android-parity-local.js'

function report(cases) {
  const count = cases.length
  const lines = cases.flatMap((id, i) => [1, 0].map(code => {
    const [name, method] = id.split('.')
    return [
      'INSTRUMENTATION_STATUS: class=org.schwier.leoposta.' + name,
      'INSTRUMENTATION_STATUS: current=' + (i + 1),
      'INSTRUMENTATION_STATUS: id=AndroidJUnitRunner',
      'INSTRUMENTATION_STATUS: numtests=' + count,
      'INSTRUMENTATION_STATUS: stream=' + (code ? '' : '.'),
      'INSTRUMENTATION_STATUS: test=' + method,
      'INSTRUMENTATION_STATUS_CODE: ' + code
    ].join('\n')
  }))
  return [...lines, 'INSTRUMENTATION_RESULT: stream=', '', 'OK (' + count + ' tests)', '',
    'INSTRUMENTATION_CODE: -1'].join('\r\n')
}

test('standalone device checks require real completions, including offline MIME and delayed duplicates', () => {
  const required = ['AlertDraftTest.inboxActionsAndSelectionSurviveAnAlert',
    'AlertDraftTest.restoredAndVisibleEditorsWinOverNotificationTaps',
    'AlertStorageTest.alertTicketsAreSingleUseAndRemovedWithTheirFolder',
    'ContactImagesTest.chosenFilesBecomeBoundedJpegsWithWhiteBackground',
    'ContactImagesTest.malformedOversizedAndPartialPicturesAreRejected',
    'ScreensJourneyTest.waitsForDeferredRowsBelowTheViewport',
    'ScreensJourneyTest.waitsForFolderActionsBeforeCheckingStatus',
    'ScreensJourneyTest.taskValidationTargetsTheActiveEditor',
    'ScreensJourneyTest.setupTracksSystemLightAndDarkMode',
    'ScreensJourneyTest.failedSnoozeDoesNotLeaveAWaitingRecord',
    'VisibleReaderTest.rendersPngAttachmentAndClosesItsPreview',
    'VisibleReaderTest.switchesToThePlainAlternativeAndBack',
    'VisibleReaderTest.opensLocalConversationExplicitlyAndClosesIt',
    'VisibleMarkdownTest.dismissesMarkdownThenReplacesOnlyTheSelectionWithFormattedSource',
    'OfflineTest.managedSelectionKeepsMailAndAttachmentsButRetiresTheOldCache',
    'OfflineTest.offlineMimeSurvivesReopeningWithinTheCurrentMailbox',
    'DeliveryTransferTest.accountCheckKeepsJobsDormantAndDoesNotResolveUncertainDeliveries',
    'DeliveryTransferTest.delayedDuplicateFailsTheRecoveryProofEvenWhenTheComposeDraftIsGone',
    'NetworkJobsTest.deferredMailHasOneNetworkJobAndCanBeTakenBack',
    'NetworkJobsTest.catchUpKeepsOnePeriodicNetworkJob',
    'NetworkJobsTest.snoozeKeepsBothNetworkChecksUntilRemoved']
  for (const id of required) assert.ok(deviceStorageTests.includes(id), id)
  const complete = report(deviceStorageTests)
  assert.equal(verifyStorageResults(complete), deviceStorageTests.length)
  assert.equal(verifyStorageResults(report([...deviceStorageTests, 'OfflineTest.additionalCase'])), deviceStorageTests.length + 1)
  for (const id of deviceStorageTests) {
    assert.throws(() => verifyStorageResults(report(deviceStorageTests.filter(test => test !== id))), /Missing/)
  }
  for (const broken of [
    '', 'OK (14 tests)', report([...deviceStorageTests, deviceStorageTests[0]]),
    complete.replace('org.schwier.leoposta.', 'org.example.foreign.'),
    complete.replace('id=AndroidJUnitRunner', 'id=OtherRunner'),
    complete.replace('current=1', 'current=2'), complete.replace('numtests=', 'numtests=999'),
    complete.replace('STATUS_CODE: 1', 'STATUS_CODE: 0'),
    ...[-1, -2, -3, -4].map(code => complete.replace('STATUS_CODE: 0', 'STATUS_CODE: ' + code)),
    complete.replace('OK (', 'OK (2'), complete.replace('INSTRUMENTATION_CODE: -1', 'INSTRUMENTATION_CODE: 0'),
    complete.replace('INSTRUMENTATION_CODE: -1', ''), complete + '\nINSTRUMENTATION_CODE: -1'
  ]) assert.throws(() => verifyStorageResults(broken))
})

test('offline messages, drafts, flags, snooze and scheduling have concrete device cases with limited scope', () => {
  const catalogue = JSON.parse(readFileSync('docs/android-parity.json'))
  const journey = 'android-local.device.ts#Android checks protected drafts, offline mail and persisted delivery jobs on the device'
  for (const id of ['compose.drafts', 'send.schedule', 'send.undo-window', 'offline.flags', 'message.snooze',
    'offline.bodies', 'offline.headers', 'offline.attachments']) {
    const row = catalogue.features.find(row => row.id === id)
    assert.equal(row.androidDevice, journey, id)
    assert.ok(row.linux && row.partial, id)
  }
})

test('using the clipboard needs independent permission for the selected disposable emulator', async () => {
  const { clipboardFixture } = await import('./android-parity-local.js')
  const name = 'Disposable_29'
  for (const [avd, approved] of [
    [undefined, undefined], ['', ''], [name, undefined], [name, ''], [name, 'Personal'],
    [name, '*'], ['bad name', 'bad name'], [name, name + ' '], [name, name.toLowerCase()]
  ]) {
    assert.throws(() => clipboardFixture(avd, approved), /clipboard/i)
  }
  assert.deepEqual(clipboardFixture(name, name), ['-e', 'pasteFixture', 'empty-avd'])
})
