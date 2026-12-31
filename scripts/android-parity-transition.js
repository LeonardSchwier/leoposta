export function deviceTransitions(signals, disconnect, connect) {
  const expected = [...signals]
  let index = 0
  let active
  let failed = false
  let closed = false

  async function change(marker) {
    if (closed) return false
    if (failed || active || index >= expected.length || typeof marker !== 'string' || marker !== expected[index]) {
      failed = true
      return false
    }
    const apply = index === 1 ? connect : disconnect
    active = Promise.resolve().then(() => apply()).then(ok => ok === true, () => false).then(ok => {
      active = undefined
      if (!ok) failed = true
      if (!failed) index++
      return !failed
    })
    return active
  }

  async function finish() {
    closed = true
    await active
    return !failed && index === expected.length
  }

  return { change, finish }
}

export async function changePorts(signal, ports, update, inspect) {
  try {
    signal.throwIfAborted()
    if (inspect) {
      let cancel
      const aborted = new Promise((resolve, reject) => {
        cancel = () => reject(signal.reason)
        signal.addEventListener('abort', cancel, { once: true })
      })
      try {
        await Promise.race([aborted, inspect(signal)])
      } finally {
        signal.removeEventListener('abort', cancel)
      }
    }
    for (const port of ports) {
      signal.throwIfAborted()
      await update(port)
    }
    return !signal.aborted
  } catch {
    return false
  }
}
