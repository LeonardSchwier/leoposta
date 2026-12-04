// Motion tokens for the few places where JavaScript has to know a duration
// (an element that fades out before it is removed). Everything else is pure
// CSS in app.css (`--motion-*`); keep both in sync. See docs/design/ux-polish.md.
export const MOTION = {
  /** Button press feedback. */
  press: 100,
  /** Context menus and popovers. */
  menu: 120,
  /** Dialogs, sheets, the command palette. */
  dialog: 160,
  /** Toasts sliding in. */
  toast: 200,
  /** Anything leaving the screen: faster than entering. */
  exit: 120,
} as const

type MatchMedia = (query: string) => { matches: boolean }

function defaultMatchMedia(): MatchMedia | undefined {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? (q) => window.matchMedia(q)
    : undefined
}

/** True when the user asked the OS for less motion. Never throws. */
export function prefersReducedMotion(matchMedia: MatchMedia | undefined = defaultMatchMedia()): boolean {
  if (!matchMedia) return false
  try {
    return matchMedia('(prefers-reduced-motion: reduce)').matches === true
  } catch {
    return false
  }
}

/** How long to keep a leaving element around: 0 under reduced motion. */
export function exitDuration(ms: number, matchMedia: MatchMedia | undefined = defaultMatchMedia()): number {
  return prefersReducedMotion(matchMedia) ? 0 : ms
}
