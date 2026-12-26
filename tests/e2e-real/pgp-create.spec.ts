import fs from 'node:fs'
import { test, expect } from './fixtures'
import { openPreferences } from './helpers-actions'

test('a key is created in Preferences, saved as a backup and survives a reload', async ({ app, desktop }) => {
  await openPreferences(app, 'Accounts')
  await app.getByLabel('New passphrase').fill('lange Passphrase')
  await app.getByLabel('Repeat passphrase').fill('other Passphrase')
  await app.getByRole('button', { name: 'Create key' }).click()
  await expect(app.getByText('The two passphrases differ')).toBeVisible()
  await app.getByLabel('Repeat passphrase').fill('lange Passphrase')
  await app.getByRole('button', { name: 'Create key' }).click()
  const state = app.getByTestId('pgp-state')
  await expect(state).toContainText('unlocked')
  await expect(app.getByRole('button', { name: 'Create key' })).toHaveCount(0)

  if (!desktop) {
    const download = app.waitForEvent('download')
    await state.getByRole('button', { name: 'Save backup' }).click()
    const saved = fs.readFileSync(await (await download).path(), 'utf8')
    expect(saved).toContain('BEGIN PGP PRIVATE KEY BLOCK')
    const second = app.waitForEvent('download')
    await state.getByRole('button', { name: 'Save public key' }).click()
    expect(fs.readFileSync(await (await second).path(), 'utf8')).toContain('BEGIN PGP PUBLIC KEY BLOCK')
  }

  await app.reload()
  await openPreferences(app, 'Accounts')
  await expect(app.getByTestId('pgp-own-key')).toHaveCount(1)
})
