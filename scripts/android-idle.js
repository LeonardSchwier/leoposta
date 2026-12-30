function lines(consume) {
  let partial = ''
  return chunk => {
    const parts = (partial + chunk.toString('latin1')).split('\r\n')
    partial = parts.pop().slice(-96)
    for (const line of parts) consume(line)
  }
}

export function observeIdleDelivery(run, deliver) {
  const marker = 'Activity stopped for IDLE ' + run
  let output = ''
  let stopped = false
  let pending
  let delivery
  let arrived = false

  function inject() {
    if (!stopped || !pending || delivery) return
    pending.selected = true
    delivery = deliver().then(() => null, error => ({ error }))
  }

  return {
    output(chunk) {
      if (stopped) return
      output += chunk.toString()
      stopped = output.includes(marker)
      output = stopped ? '' : output.slice(-marker.length)
      inject()
    },
    watch(app, provider) {
      let tag
      let active
      function end() {
        if (pending === active) pending = undefined
        tag = undefined
        active = undefined
      }
      app.on('close', end).on('end', end)
      provider.on('close', end).on('end', end)
      app.on('data', lines(line => {
        if (line.toUpperCase() === 'DONE') end()
        const request = /^([A-Za-z0-9]+) IDLE$/i.exec(line)
        if (request) {
          end()
          tag = request[1]
        }
      }))
      provider.on('data', lines(line => {
        if (!tag) return
        const completion = /^([A-Za-z0-9]+) (?:OK|NO|BAD)(?: |$)/i.exec(line)
        if (completion?.[1] === tag || /^\* BYE(?: |$)/i.test(line)) return end()
        if (!active && /^\+(?: |$)/.test(line)) {
          active = { selected: false }
          pending = active
          inject()
        } else if (active?.selected && /^\* 2 EXISTS$/i.test(line)) {
          arrived = true
        }
      }))
    },
    async verify() {
      if (!delivery) throw Error('Expected background activity and active IMAP IDLE before delivery')
      const failed = await delivery
      if (failed) throw failed.error
      if (!arrived) throw Error('Missing EXISTS on the original IDLE connection')
    }
  }
}
