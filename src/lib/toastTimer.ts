/**
 * Showing the app's toast: each message stays its full time. A new message
 * cancels the timer of the one before (else that timer cleared the new
 * message early, e.g. a 6 s notice cut to the rest of a 3 s one).
 */
export function toastController(
  set: (message: string) => void,
  schedule: (fn: () => void, ms: number) => ReturnType<typeof setTimeout> = setTimeout,
  cancel: (t: ReturnType<typeof setTimeout>) => void = clearTimeout
): (message: string, ms?: number) => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  return (message: string, ms = 3000) => {
    if (timer !== undefined) cancel(timer)
    set(message)
    timer = schedule(() => { timer = undefined; set('') }, ms)
  }
}
