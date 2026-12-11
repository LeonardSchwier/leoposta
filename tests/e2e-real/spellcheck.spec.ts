import { test, expect, TOKEN } from './fixtures'
import { openCompose } from './helpers-sending'
import { openPreferences } from './helpers-actions'

test('spell check: on by default for subject, message and signature; language and switch live in Preferences', async ({ app, request, baseURL }) => {
  const prefs = async () => (await request.get(`${baseURL}/api/preferences`, { headers: { 'x-leoposta-token': TOKEN } })).json()
  const fields = async () => {
    await openCompose(app)
    const out = await app.evaluate(() => ['compose-subject', 'compose-body'].map((id) => {
      const el = document.getElementById(id) as HTMLInputElement
      return { spellcheck: el.spellcheck, lang: el.getAttribute('lang') }
    }))
    await app.keyboard.press('Escape')
    return out
  }
  const closeCompose = async () => {
    const discard = app.getByRole('button', { name: /Discard|Close/ }).first()
    if (await discard.isVisible().catch(() => false)) await discard.click()
  }

  expect(await fields()).toEqual([{ spellcheck: true, lang: null }, { spellcheck: true, lang: null }])
  await closeCompose()

  await openPreferences(app, 'General')
  const saved = () => app.waitForResponse((r) => r.url().endsWith('/api/preferences') && r.request().method() === 'PUT' && r.ok())
  let wait = saved()
  await app.getByLabel('Language', { exact: true }).selectOption('de')
  await wait
  expect(await prefs()).toMatchObject({ spellcheck: true, spellLang: 'de' })
  const dialog = app.getByRole('dialog', { name: 'Preferences' })
  await dialog.getByRole('tab', { name: 'Accounts', exact: true }).click()
  await expect(app.locator('#sig-text')).toHaveAttribute('lang', 'de')
  await expect(app.locator('#sig-text')).toHaveJSProperty('spellcheck', true)
  await dialog.getByRole('tab', { name: 'General', exact: true }).click()

  wait = saved()
  await app.getByLabel('Check spelling while writing').uncheck()
  await wait
  expect(await prefs()).toMatchObject({ spellcheck: false })
  await expect(app.getByLabel('Language', { exact: true })).toBeDisabled()
  await dialog.getByRole('tab', { name: 'Accounts', exact: true }).click()
  await expect(app.locator('#sig-text')).toHaveJSProperty('spellcheck', false)
  await app.getByRole('button', { name: 'Close preferences' }).click()

  await openCompose(app)
  await expect(app.locator('#compose-subject')).toHaveJSProperty('spellcheck', false)
  await expect(app.locator('#compose-body')).toHaveJSProperty('spellcheck', false)
  await expect(app.locator('#compose-body')).not.toHaveAttribute('lang', /./)
})

test('the desktop shell is told the spell-check switch and language at start and on every change', async ({ app }) => {
  await app.addInitScript(() => {
    const w = window as unknown as { __spell: string[], __TAURI_INTERNALS__: unknown }
    w.__spell = []
    w.__TAURI_INTERNALS__ = {
      invoke: (cmd: string, args: { enabled?: boolean, language?: string }) => {
        if (cmd === 'set_spellcheck') w.__spell.push(`${args.enabled}:${args.language}`)
        return Promise.resolve(true)
      },
    }
  })
  await app.reload()
  const spell = () => app.evaluate(() => (window as unknown as { __spell: string[] }).__spell)
  await expect.poll(spell).toEqual(['true:auto'])
  await openPreferences(app, 'General')
  await app.getByLabel('Language', { exact: true }).selectOption('de')
  await expect.poll(spell).toEqual(['true:auto', 'true:de'])
  await app.getByLabel('Check spelling while writing').uncheck()
  await expect.poll(spell).toEqual(['true:auto', 'true:de', 'false:de'])
})
