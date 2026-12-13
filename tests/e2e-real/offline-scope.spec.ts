import { test, expect, TOKEN, mbox } from './fixtures'
import { copied, offlineStatus } from './helpers-offline'
import { openPreferences } from './helpers-actions'

const H = { 'x-leoposta-token': TOKEN }

test.use({ allowApiErrors: [/api\/idle/] })

test('Preferences > Offline: a time window and a folder choice limit the copy, the server keeps everything, and widening brings it back', async ({ app, request, baseURL, user, mailbox }) => {
  test.setTimeout(150_000)
  const base = baseURL!
  await mailbox.createFolder('Archive')
  await mailbox.seed('INBOX', [
    { subject: 'Recent', text: 'Recent text', date: new Date() },
    { subject: 'Ancient', text: 'Ancient text', date: new Date(Date.UTC(2020, 0, 1, 10)) },
  ])
  await mailbox.seed('Archive', [{ subject: 'Filed', text: 'Filed text', date: new Date() }])
  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await copied(request, base, user, 3)
  await app.reload()

  await openPreferences(app, 'Offline')
  const scope = app.getByTestId('offline-scope').getByRole('combobox')
  await expect(scope).toHaveValue('all')
  await expect(app.getByTestId('offline-scope-hint')).toHaveCount(0)

  await scope.selectOption({ label: 'The last 3 months' })
  await copied(request, base, user, 2)
  await expect(app.getByTestId('offline-scope-hint')).toContainText('older than 3 months')
  await expect(app.getByTestId('offline-mail')).toContainText('2 messages in')

  await app.getByTestId('offline-folder-choice').getByText(/Folders to copy/).click()
  const archive = app.getByTestId('offline-folder-choice').getByLabel(new RegExp(`${mbox('Archive').replace('.', '\\.')}$`))
  await expect(archive).toBeChecked()
  await expect(app.getByTestId('offline-folder-choice').getByLabel('INBOX', { exact: true })).toBeDisabled()
  await archive.uncheck()
  await copied(request, base, user, 1)
  await expect(app.getByTestId('offline-scope-hint')).toContainText('1 folder is not copied')
  const s = await offlineStatus(request, base, user)
  expect((s as unknown as { usage: { folders: { path: string }[] } }).usage.folders.map((f) => f.path)).toEqual(['INBOX'])

  const onServer = await mailbox.messages('INBOX')
  expect(onServer.map((m) => m.subject).sort()).toEqual(['Ancient', 'Recent'])
  expect((await mailbox.messages('Archive')).map((m) => m.subject)).toEqual(['Filed'])

  await scope.selectOption({ label: 'Everything' })
  await archive.check()
  await copied(request, base, user, 3)
  await expect(app.getByTestId('offline-scope-hint')).toHaveCount(0)
  await expect(app.getByTestId('offline-mail')).toContainText('3 messages in')
})
