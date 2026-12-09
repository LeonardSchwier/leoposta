import { test, expect, TOKEN } from './fixtures'
import type { Page } from '@playwright/test'

type Call = { cmd: string, name?: string, data?: string, dir?: string | null, start?: string | null }
type Win = { __calls: Call[], __pick: string[] }

async function desktopShell(app: Page) {
  await app.addInitScript(() => {
    const w = window as unknown as Record<string, unknown> & Win
    w.__calls = []
    w.__pick = ['/srv/files/Invoices']
    w.__TAURI_INTERNALS__ = {
      invoke: (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === 'save_download') {
          w.__calls.push({ cmd, name: args.name as string, data: args.data as string, dir: args.dir as string | null })
          const folder = (args.dir as string | null) || '/home/erika/Downloads'
          return Promise.resolve({ id: w.__calls.length - 1, name: args.name, folder })
        }
        if (cmd === 'pick_folder') {
          w.__calls.push({ cmd, start: args.start as string | null })
          return Promise.resolve(w.__pick.shift() ?? null)
        }
        return Promise.resolve(true)
      },
    }
  })
  await app.reload()
}

const calls = (app: Page) => app.evaluate(() => (window as unknown as Win).__calls)
const saves = async (app: Page) => (await calls(app)).filter((c) => c.cmd === 'save_download')

test('Download asks where to save; Remember keeps the folder and stops asking; Preferences turns asking back on; Cancel saves nothing', async ({ app, mailbox, request, baseURL }) => {
  const content = 'Invoice 2026-12, total 42.00\n'
  await mailbox.seed('INBOX', [{ subject: 'Invoice December', text: 'See attachment.', attachments: [{ filename: 'invoice.txt', content: Buffer.from(content), contentType: 'text/plain' }] }])
  await desktopShell(app)
  const prefs = async () => (await request.get(`${baseURL}/api/preferences`, { headers: { 'x-leoposta-token': TOKEN } })).json()

  await app.locator('.message-row').filter({ hasText: 'Invoice December' }).locator('.message-subject').click()
  const item = app.locator('.attachment-item').filter({ hasText: 'invoice.txt' })
  await item.locator('.att-download').click()
  const dialog = app.getByRole('dialog', { name: 'Save Attachment' })
  await expect(dialog).toContainText('“invoice.txt”')
  await expect(dialog.getByTestId('save-folder')).toHaveText('Downloads')
  await dialog.getByRole('button', { name: 'Choose Folder…' }).click()
  await expect(dialog.getByTestId('save-folder')).toHaveText('Invoices')
  await expect(dialog).toContainText('/srv/files/Invoices')
  await dialog.getByLabel("Remember this folder and don't ask again").check()
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(app.getByTestId('toast')).toContainText('Saved “invoice.txt” to Invoices')
  let s = await saves(app)
  expect(s).toHaveLength(1)
  expect(s[0]).toMatchObject({ name: 'invoice.txt', dir: '/srv/files/Invoices' })
  expect(Buffer.from(s[0].data!, 'base64').toString()).toBe(content)
  expect(await prefs()).toMatchObject({ downloadAsk: false, downloadDir: '/srv/files/Invoices' })

  await item.locator('.att-download').click()
  await expect.poll(async () => (await saves(app)).length).toBe(2)
  await expect(dialog).toHaveCount(0)
  expect((await saves(app))[1].dir).toBe('/srv/files/Invoices')

  await app.getByRole('button', { name: 'Main Menu' }).click()
  await app.getByRole('menuitem', { name: /^Preferences/ }).click()
  await expect(app.getByTestId('download-dir')).toHaveText('Invoices')
  await app.getByLabel('Ask where to save each attachment').check()
  await expect.poll(async () => (await prefs()).downloadAsk).toBe(true)
  await app.getByRole('button', { name: 'Use Downloads' }).click()
  await expect(app.getByTestId('download-dir')).toHaveText('Downloads')
  await expect.poll(async () => (await prefs()).downloadDir).toBe('')
  await app.getByRole('button', { name: 'Close preferences' }).click()

  await item.locator('.att-download').click()
  await expect(dialog.getByTestId('save-folder')).toHaveText('Downloads')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  await item.locator('.att-download').click()
  await expect(dialog).toBeVisible()
  await app.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  expect(await saves(app)).toHaveLength(2)
  await expect(app.locator('.attachment-error, [role=alert]')).toHaveCount(0)
})
