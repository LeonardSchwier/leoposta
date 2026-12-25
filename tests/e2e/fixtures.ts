import { test as base, expect } from '@playwright/test'

export const test = base.extend<{ _guard: void }>({
  _guard: [
    async ({ page }, use) => {
      const problems: string[] = []
      page.on('console', (m) => {
        if (m.type() === 'error') problems.push(`console.error: ${m.text()}`)
      })
      page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
      const signedIn = await page.context().request.post('/api/session', { headers: { 'x-leoposta-token': 'test-token' } })
      expect(signedIn.status()).toBe(200)
      await use()
      expect(problems, 'unexpected console errors').toEqual([])
    },
    { auto: true }
  ]
})
export { expect }
