export const deviceStorageTests = [
  'AlertDraftTest.inboxActionsAndSelectionSurviveAnAlert',
  'AlertDraftTest.restoredAndVisibleEditorsWinOverNotificationTaps',
  'AlertStorageTest.alertTicketsAreSingleUseAndRemovedWithTheirFolder',
  'ContactImagesTest.chosenFilesBecomeBoundedJpegsWithWhiteBackground',
  'ContactImagesTest.malformedOversizedAndPartialPicturesAreRejected',
  'DeliveryTransferTest.accountCheckKeepsJobsDormantAndDoesNotResolveUncertainDeliveries',
  'DeliveryTransferTest.delayedDuplicateFailsTheRecoveryProofEvenWhenTheComposeDraftIsGone',
  'DeliveryTransferTest.persistedJobCanBeWithdrawnWithoutDelivery',
  'DeliveryTransferTest.schedulingAndUndoSurviveBothSidesOfOwnershipCommit',
  'DraftStoreTest.interruptedDeliveryRequiresReviewAndRetainsReplyAndFiles',
  'NetworkJobsTest.deferredMailHasOneNetworkJobAndCanBeTakenBack',
  'NetworkJobsTest.catchUpKeepsOnePeriodicNetworkJob',
  'NetworkJobsTest.snoozeKeepsBothNetworkChecksUntilRemoved',
  'OfflineFlagsPersistenceTest.encryptedQueueSurvivesRestartAndIsAccountScoped',
  'OfflineTest.cachedMailIsBoundToCurrentAccountGeneration',
  'OfflineTest.managedSelectionKeepsMailAndAttachmentsButRetiresTheOldCache',
  'OfflineTest.offlineMimeSurvivesReopeningWithinTheCurrentMailbox',
  'PgpStorageTest.secretIsBoundToOneAccountAndSurvivesReopening',
  'ScreensJourneyTest.launchChecksSetupBeforeSaving',
  'ScreensJourneyTest.contactCannotChangeRecipientsOfAnExistingDraft',
  'ScreensJourneyTest.composeRemovesAttachmentBeforeDiscard',
  'ScreensJourneyTest.waitsForDeferredRowsBelowTheViewport',
  'ScreensJourneyTest.waitsForFolderActionsBeforeCheckingStatus',
  'ScreensJourneyTest.taskValidationTargetsTheActiveEditor',
  'ScreensJourneyTest.setupTracksSystemLightAndDarkMode',
  'ScreensJourneyTest.failedSnoozeDoesNotLeaveAWaitingRecord',
  'VisibleReaderTest.rendersPngAttachmentAndClosesItsPreview',
  'VisibleReaderTest.switchesToThePlainAlternativeAndBack',
  'VisibleReaderTest.opensLocalConversationExplicitlyAndClosesIt',
  'VisibleMarkdownTest.dismissesMarkdownThenReplacesOnlyTheSelectionWithFormattedSource',
  'SnoozeStateTest.encryptedStatePreservesSignedPackedIdentitiesAndAccountSeparation',
  'VaultTest.encryptedRoundTripAndRemoval',
  'VaultTest.nativeGenerationChange'
]

export function clipboardFixture(avd, approved) {
  if (typeof avd !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(avd) || approved !== avd) {
    throw Error('Clipboard test requires LEOPOSTA_TEST_CLIPBOARD_AVD set to the name of the disposable test emulator')
  }
  return ['-e', 'pasteFixture', 'empty-avd']
}

export function verifyStorageResults(output) {
  const completed = new Set()
  let running = null
  let fields = {}
  let total
  let summary = false
  let finished = false
  for (const line of output.replaceAll('\r', '').trim().split('\n')) {
    if (finished) throw Error('Unexpected data after instrumentation finished')
    const entry = line.match(/^INSTRUMENTATION_STATUS: (class|test|current|id|numtests)=(.*)$/)
    if (entry) {
      if (summary || entry[1] in fields) throw Error('Unexpected instrumentation field')
      fields[entry[1]] = entry[2]
    } else if (line.startsWith('INSTRUMENTATION_STATUS_CODE:')) {
      const cls = fields.class?.match(/^org\.schwier\.leoposta\.(\w+)$/)?.[1]
      total ??= Number(fields.numtests)
      if (!cls || !fields.test || !/^\w+$/.test(fields.test) || fields.id !== 'AndroidJUnitRunner' ||
          String(total) !== fields.numtests || fields.current !== String(completed.size + 1)) {
        throw Error('Invalid instrumentation result')
      }
      const id = cls + '.' + fields.test
      if (line === 'INSTRUMENTATION_STATUS_CODE: 1' && !running && !completed.has(id)) {
        running = id
      } else if (line === 'INSTRUMENTATION_STATUS_CODE: 0' && running === id) {
        completed.add(id)
        running = null
      } else {
        throw Error('Failed, skipped or duplicate device test ' + id)
      }
      fields = {}
    } else if (line.startsWith('OK (')) {
      if (summary || line !== 'OK (' + total + ' tests)') throw Error('Invalid device test count')
      summary = true
    } else if (line.startsWith('INSTRUMENTATION_CODE:')) {
      if (!summary || line !== 'INSTRUMENTATION_CODE: -1') throw Error('Instrumentation did not succeed')
      finished = true
    }
  }
  if (!finished || running || completed.size !== total || Object.keys(fields).length) {
    throw Error('Incomplete device test report')
  }
  for (const id of deviceStorageTests) if (!completed.has(id)) throw Error('Missing device test ' + id)
  return completed.size
}
