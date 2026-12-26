export function stackId(raw: string | undefined = process.env.E2E_STACK_ID): number {
  return raw && /^\d{1,3}$/.test(raw) ? Number(raw) : 0
}

export function stackDir(raw: string | undefined = process.env.E2E_STACK_ID): string {
  return `.e2e-real/stack-${stackId(raw)}`
}

export const STATE_DIR = stackDir()

export function dataDir(project: string): string {
  return `${STATE_DIR}/${project === 'desktop' ? 'data-desktop' : 'data-pwa'}`
}

export function keyLookupPort(): number {
  return 3209 + 10 * stackId()
}

export function calendarSubscribePort(): number {
  return 3207 + 10 * stackId()
}

export function autoconfigPort(): number {
  return 3208 + 10 * stackId()
}
