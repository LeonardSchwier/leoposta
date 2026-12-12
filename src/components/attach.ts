export function focusOnMount(el: HTMLElement): void {
  el.focus()
}

export function onWindowKey(key: string, handler: () => void, options: { stop?: boolean } = {}) {
  return () => {
    const listener = (e: KeyboardEvent) => {
      if (e.key !== key) return
      if (options.stop) e.stopPropagation()
      handler()
    }
    window.addEventListener('keydown', listener, true)
    return () => window.removeEventListener('keydown', listener, true)
  }
}
