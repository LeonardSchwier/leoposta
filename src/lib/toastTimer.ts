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
