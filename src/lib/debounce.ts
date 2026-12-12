export interface Debouncer {
  run: (fn: () => void) => void
  cancel: () => void
}

export function createDebouncer(ms: number): Debouncer {
  let timer: ReturnType<typeof setTimeout> | undefined
  const cancel = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }
  return {
    run(fn) {
      cancel()
      timer = setTimeout(() => {
        timer = undefined
        fn()
      }, ms)
    },
    cancel
  }
}

export type TimerHandle = ReturnType<typeof setTimeout>

export function after(ms: number, fn: () => void): TimerHandle {
  return setTimeout(fn, ms)
}

export function cancelAfter(handle: TimerHandle | null | undefined): void {
  if (handle !== null && handle !== undefined) clearTimeout(handle)
}

export function every(ms: number, fn: () => void): TimerHandle {
  return setInterval(fn, ms)
}

export function stopEvery(handle: TimerHandle | null | undefined): void {
  if (handle !== null && handle !== undefined) clearInterval(handle)
}
