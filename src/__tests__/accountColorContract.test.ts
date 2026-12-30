import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { ACCOUNT_COLORS, accountColor } from '../lib/accountColor'
import { parseSettingsFile } from '../lib/settingsFile'

const contract: {
  version: number
  settings: { accounts: Record<string, unknown>[] }
  palette: { id: string, rgb: string }[]
  cases: { position: number, chosen: string, expected: string }[]
} = JSON.parse(readFileSync('docs/contracts/account-colors.json', 'utf8'))

test('duplicate settings keep all fields from the first supported account', () => {
  const { accounts } = parseSettingsFile(JSON.stringify(contract.settings))
  expect(accounts).toMatchObject([contract.settings.accounts[0]])
})

test('automatic colours resolve to the shared CSS palette in order', () => {
  expect(contract.version).toBe(1)
  expect(ACCOUNT_COLORS).toEqual(contract.palette.map(({ id }) => id))
  const css = readFileSync('src/app.css', 'utf8')
  const accounts = contract.palette.map(({ id }) => ({ email: id + '@example.test' }))
  contract.palette.forEach(({ id, rgb }, index) => {
    const variable = '--account-' + id
    expect(accountColor(accounts, accounts[index].email)).toBe(`var(${variable})`)
    expect(css).toMatch(new RegExp(`${variable}:\\s*${rgb};`))
  })
})

test.each(contract.cases)('position $position with "$chosen" resolves to $expected', ({ position, chosen, expected }) => {
  const email = 'target@example.test'
  const accounts = Array.from({ length: position + 1 }, (_, index) => ({
    email: index === position ? email : `other-${index}@example.test`,
    color: chosen,
  }))
  expect(accountColor(accounts, email)).toBe(`var(--account-${expected})`)
})
