import { expect, type Locator, type Page } from '@playwright/test'
import type { Mailbox } from './fixtures'

export function row(page: Page, subject: string): Locator {
  return page.locator('.message-row').filter({ hasText: subject })
}

export async function openMailbox(page: Page, label: string) {
  await page.locator('.sidebar .folder-item').filter({ has: page.locator('.folder-name', { hasText: new RegExp(`^${label}$`) }) }).click()
  await expect(page.locator('.folder-title')).not.toHaveText('')
}

export function badge(page: Page, label: string): Locator {
  return page.locator('.sidebar .folder-item')
    .filter({ has: page.locator('.folder-name', { hasText: new RegExp(`^${label}$`) }) })
    .locator('.badge')
}

export async function contextAction(page: Page, subject: string, item: string) {
  await row(page, subject).click({ button: 'right' })
  await page.locator('.context-menu .context-menu-item')
    .filter({ has: page.locator('.item-label', { hasText: new RegExp(`^${item}$`) }) }).click()
}

export async function openRow(page: Page, subject: string) {
  await row(page, subject).locator('.message-subject').click()
  await expect(page.locator('.message-view .message-subject')).toHaveText(subject)
}

export const toast = (page: Page) => page.getByTestId('toast')

export async function flagsOf(mailbox: Mailbox, folder: string, subject: string): Promise<string[]> {
  const m = (await mailbox.messages(folder)).find((x) => x.subject === subject)
  if (!m) throw new Error(`${subject} not in ${folder}`)
  return m.flags
}

export async function subjects(mailbox: Mailbox, folder: string): Promise<string[]> {
  return (await mailbox.messages(folder)).map((m) => m.subject).sort()
}

export type PreferencesPage = 'General' | 'Accounts' | 'Privacy & Safety' | 'Offline' | 'Rules' | 'Account Health'

export async function openPreferences(page: Page, section?: PreferencesPage) {
  await page.getByRole('button', { name: 'Main Menu' }).click()
  await page.getByRole('menuitem', { name: /^Preferences/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Preferences' })
  await expect(dialog).toBeVisible()
  if (section) {
    await dialog.getByRole('tab', { name: section, exact: true }).click()
    await expect(dialog.getByRole('tab', { name: section, exact: true })).toHaveAttribute('aria-selected', 'true')
  }
}

export async function moreMenu(page: Page, item: RegExp) {
  await page.locator('.message-view').getByRole('button', { name: 'More' }).click()
  await page.getByRole('menu', { name: 'More' }).getByRole('menuitem', { name: item }).click()
}

export async function animationsSettled(p: Page) {
  await p.evaluate(() => Promise.all(document.getAnimations()
    .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
    .map((a) => a.finished.catch(() => undefined))))
}
