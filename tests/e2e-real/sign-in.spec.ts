import fs from 'node:fs'
import path from 'node:path'
import { test, expect, TOKEN } from './fixtures'

test.describe('a browser that is not signed in', () => {
  test.use({ signedIn: false, allowApiErrors: [/(\/api\/session -> |Failed to load resource.*)4(01|29)/] })

  test('sees no mail, signs in once with the link, and stays signed in', async ({ page, account, context }) => {
    void account
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Sign In to Leoposta' })).toBeVisible()
    await expect(page.locator('.sidebar')).toHaveCount(0)

    await page.getByLabel('Sign-in link').fill('http://localhost:3001/#token=wrong')
    await page.getByRole('button', { name: 'Sign In' }).click()
    await expect(page.getByRole('alert')).toHaveText(/^(This link is not valid\. Print a new one|Too many attempts\. Wait one minute) and try again\.$/)

    await page.goto(`/#token=${TOKEN}`)
    await expect(page.locator('.sidebar')).toBeVisible()
    expect(page.url()).not.toContain('token')
    const cookie = (await context.cookies(new URL('/api/', page.url()).href)).find((c) => c.name.startsWith('leoposta_'))!
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Strict', path: '/api' })
    expect(cookie.value).not.toContain(TOKEN)

    await page.reload()
    await expect(page.locator('.sidebar')).toBeVisible()
  })

  test('accepts the pasted link and then updates mail over the event stream without a token in the URL', async ({ page, account, mailbox }) => {
    void account
    await page.goto('/')
    const stream = page.waitForRequest((r) => r.url().includes('/api/idle'))
    await page.getByLabel('Sign-in link').fill(`http://localhost:3001/#token=${TOKEN}`)
    await page.getByRole('button', { name: 'Sign In' }).click()
    await expect(page.locator('.sidebar')).toBeVisible()
    expect((await stream).url()).not.toContain('token')
    await expect(async () => {
      await mailbox.seed('INBOX', [{ subject: 'Arrives by itself' }])
      await expect(page.locator('.message-row').filter({ hasText: 'Arrives by itself' }).first()).toBeVisible({ timeout: 4000 })
    }, 'mail that arrives after the stream is open shows up without a reload').toPass({ timeout: 30_000 })
  })
})

test('the files every visitor can load hold no token', async ({ request, baseURL, desktop }) => {
  const dist = desktop ? 'dist-e2e-desktop' : 'dist-e2e'
  const files = fs.readdirSync(dist, { recursive: true, encoding: 'utf8' }).filter((f) => fs.statSync(path.join(dist, f)).isFile())
  expect(files.length).toBeGreaterThan(5)
  for (const f of files) expect(fs.readFileSync(path.join(dist, f)).includes(TOKEN), f).toBe(false)
  expect([401, 429]).toContain((await request.get(`${baseURL}/api/accounts`)).status())
})
