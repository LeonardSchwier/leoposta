import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { applyBuildInfo } from './scripts/build-info.js'

applyBuildInfo()

const domTests = [
  'src/__tests__/session.test.ts',
  'src/__tests__/Calendar.test.ts',
  'src/__tests__/addContactDialog.test.ts',
  'src/__tests__/Sidebar.test.ts',
  'src/__tests__/a11yKeyboard.test.ts',
  'src/__tests__/appDialogs.test.ts',
  'src/__tests__/appAccountSwitch.test.ts',
  'src/__tests__/appSearch.test.ts',
  'src/__tests__/appFocus.test.ts',
  'src/__tests__/appNavigation.test.ts',
  'src/__tests__/appOpenUnread.test.ts',
  'src/__tests__/appBulk.test.ts',
  'src/__tests__/appPalette.test.ts',
  'src/__tests__/appSelection.test.ts',
  'src/__tests__/appShortcuts.test.ts',
  'src/__tests__/appStartRefresh.test.ts',
  'src/__tests__/appStaleList.test.ts',
  'src/__tests__/appPaging.test.ts',
  'src/__tests__/appUnifiedInbox.test.ts',
  'src/__tests__/boot.test.ts',
  'src/__tests__/calendarEditor.test.ts',
  'src/__tests__/compose.test.ts',
  'src/__tests__/composePaste.test.ts',
  'src/__tests__/composePasteSize.test.ts',
  'src/__tests__/composeDecryptedReply.test.ts',
  'src/__tests__/composePgp.test.ts',
  'src/__tests__/contactsEditor.test.ts',
  'src/__tests__/conversationView.test.ts',
  'src/__tests__/contextMenuKeyboard.test.ts',
  'src/__tests__/contextMenuIcons.test.ts',
  'src/__tests__/damagedFilesNotice.test.ts',
  'src/__tests__/deliveryNotices.test.ts',
  'src/__tests__/notificationSettings.test.ts',
  'src/__tests__/desktopDownload.test.ts',
  'src/__tests__/destructiveRepeat.test.ts',
  'src/__tests__/linkDialog.test.ts',
  'src/__tests__/mailEvents.test.ts',
  'src/__tests__/dragImage.test.ts',
  'src/__tests__/editScheduledWaiting.test.ts',
  'src/__tests__/editUnsent.test.ts',
  'src/__tests__/feedbackWidgets.test.ts',
  'src/__tests__/encryptedAttachmentView.test.ts',
  'src/__tests__/messageListRow.test.ts',
  'src/__tests__/movePicker.test.ts',
  'src/__tests__/focusGuard.test.ts',
  'src/__tests__/invitationCard.test.ts',
  'src/__tests__/offlineCacheWiring.test.ts',
  'src/__tests__/outbox.test.ts',
  'src/__tests__/outboxWiring.test.ts',
  'src/__tests__/pdfRender.test.ts',
  'src/__tests__/pgpKeysUi.test.ts',
  'src/__tests__/pgpMessageView.test.ts',
  'src/__tests__/pgpPublishUi.test.ts',
  'src/__tests__/recipientAutocomplete.test.ts',
  'src/__tests__/refreshController.test.ts',
  'src/__tests__/refreshStore.test.ts',
  'src/__tests__/reply.test.ts',
  'src/__tests__/sanitizeHtml.test.ts',
  'src/__tests__/safeView.test.ts',
  'src/__tests__/serverLookup.test.ts',
  'src/__tests__/settings.test.ts',
  'src/__tests__/saveDraft.test.ts',
  'src/__tests__/shell.test.ts',
  'src/__tests__/shellTextScale.test.ts',
  'src/__tests__/shellContract.test.ts',
  'src/__tests__/smimeUi.test.ts',
  'src/__tests__/subscriptions.test.ts',
  'src/__tests__/splitHandle.test.ts',
  'src/__tests__/svelteCheckFixes.test.ts',
  'src/__tests__/toast.test.ts',
  'src/__tests__/unsubscribe.test.ts',
  'src/__tests__/unsureSend.test.ts',
  'src/__tests__/unsubscribeGuard.test.ts',
  'src/__tests__/tasksView.test.ts',
  'src/__tests__/undoSend.test.ts',
  'src/__tests__/windowDrag.test.ts',
  'src/__tests__/layout.test.ts',
  'src/__tests__/appLayout.test.ts',
  'src/__tests__/popover.test.ts',
  'src/__tests__/appDrawer.test.ts',
  'src/__tests__/gnomeChoices.test.ts',
  'src/__tests__/modalScrollbars.test.ts'
]

export default defineConfig({
  plugins: [svelte({ hot: false })],
  resolve: {
    conditions: ['browser'],
    alias: { 'virtual:pwa-register': fileURLToPath(new URL('./src/__tests__/stubs/pwaRegister.ts', import.meta.url)) }
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          include: ['src/**/*.{test,spec}.{ts,js}', 'tests/e2e-real/**/*.test.ts'],
          exclude: domTests,
          environment: 'node'
        }
      },
      {
        extends: true,
        test: {
          name: 'dom',
          include: domTests,
          environment: 'jsdom'
        }
      }
    ]
  }
})
