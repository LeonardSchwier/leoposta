export const ACCOUNT_COLORS = ['blue', 'green', 'orange', 'purple', 'red', 'teal', 'pink', 'brown'] as const

export type AccountColor = typeof ACCOUNT_COLORS[number]

export function accountColor(accounts: ReadonlyArray<{ email: string, color?: string }>, email: string): string {
  const at = accounts.findIndex((a) => a.email === email)
  const chosen = ACCOUNT_COLORS.find((c) => c === accounts[at]?.color)
  return `var(--account-${chosen ?? ACCOUNT_COLORS[Math.max(0, at) % ACCOUNT_COLORS.length]})`
}
