import { after, cancelAfter, type TimerHandle } from './debounce'

export function toastController(
  set: (message: string) => void,
  schedule: (fn: () => void, ms: number) => TimerHandle = (fn, ms) => after(ms, fn),
  cancel: (t: TimerHandle) => void = cancelAfter
): (message: string, ms?: number) => void {
  let timer: TimerHandle | undefined
  return (message: string, ms = 3000) => {
    if (timer !== undefined) cancel(timer)
    set(message)
    timer = schedule(() => { timer = undefined; set('') }, ms)
  }
}
