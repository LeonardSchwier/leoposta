import { test, expect } from './fixtures'

test('Open on a saved file the shell refuses to open shows the reason, and a normal file is opened by id only', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [{ subject: 'Two files', text: 'See', attachments: [
    { filename: 'setup.sh', content: Buffer.from('#!/bin/sh\necho hi\n'), contentType: 'text/x-shellscript' },
    { filename: 'notes.txt', content: Buffer.from('hello\n'), contentType: 'text/plain' },
  ] }])
  await app.addInitScript(() => {
    const w = window as unknown as { __opened: unknown[], __TAURI_INTERNALS__: unknown }
    w.__opened = []
    let n = 0
    w.__TAURI_INTERNALS__ = {
      invoke: (cmd: string, args: { id?: number, name?: string, dir?: string | null }) => {
        if (cmd === 'save_download') return Promise.resolve({ id: n++, name: args.name, folder: '/home/erika/Downloads' })
        if (cmd === 'open_download') {
          w.__opened.push(args.id)
          return args.id === 0
            ? Promise.reject('"setup.sh" can start a program, so Leoposta does not open it. It is saved in your folder; open it from there only if you trust the sender.')
            : Promise.resolve(null)
        }
        return Promise.resolve(true)
      },
    }
  })
  await app.reload()
  await app.locator('.message-row').filter({ hasText: 'Two files' }).locator('.message-subject').click()
  const opened = () => app.evaluate(() => (window as unknown as { __opened: unknown[] }).__opened)

  await app.locator('.attachment-item').filter({ hasText: 'setup.sh' }).locator('.att-download').click()
  const askSave = app.getByRole('dialog', { name: 'Save Attachment' })
  await askSave.getByRole('button', { name: 'Save', exact: true }).click()
  const toast = app.getByTestId('toast')
  await expect(toast).toContainText('Saved “setup.sh”')
  await toast.getByRole('button', { name: 'Open' }).click()
  await expect(app.getByTestId('toast').last()).toContainText('can start a program')
  expect(await opened()).toEqual([0])

  await app.locator('.attachment-item').filter({ hasText: 'notes.txt' }).locator('.att-download').click()
  await askSave.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(app.getByTestId('toast').last()).toContainText('Saved “notes.txt”')
  await app.getByTestId('toast').last().getByRole('button', { name: 'Open' }).click()
  await expect.poll(opened).toEqual([0, 1])
})
