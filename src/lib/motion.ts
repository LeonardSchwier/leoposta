export const MOTION = {
  press: 100,
  menu: 120,
  dialog: 160,
  toast: 200,
  exit: 120,
} as const

type MatchMedia = (query: string) => { matches: boolean }

function defaultMatchMedia(): MatchMedia | undefined {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? (q) => window.matchMedia(q)
    : undefined
}

export function prefersReducedMotion(matchMedia: MatchMedia | undefined = defaultMatchMedia()): boolean {
  if (!matchMedia) return false
  try {
    return matchMedia('(prefers-reduced-motion: reduce)').matches === true
  } catch {
    return false
  }
}

export function exitDuration(ms: number, matchMedia: MatchMedia | undefined = defaultMatchMedia()): number {
  return prefersReducedMotion(matchMedia) ? 0 : ms
}
