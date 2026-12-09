export function after(ms, fn) {
  return setTimeout(fn, ms)
}

export function cancel(handle) {
  clearTimeout(handle)
}

export function pause(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
