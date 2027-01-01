function lines(consume) {
  let partial = ''
  return chunk => {
    const parts = (partial + chunk.toString('latin1')).split('\r\n')
    partial = parts.pop().slice(-96)
    for (const line of parts) consume(line)
  }
}

function acceptedConnections() {
  let latest = 0
  const pending = new Map()
  const tracked = new WeakSet()
  return {
    accept(socket) {
      const port = socket.remotePort
      if (socket.remoteAddress !== '127.0.0.1' || !Number.isInteger(port) || port < 1 || port > 65535 ||
          pending.has(port)) throw Error('Expected a unique loopback connection')
      const id = ++latest
      pending.set(port, id)
      socket.once('close', () => {
        if (pending.get(port) === id) pending.delete(port)
      })
    },
    identify(client) {
      const id = pending.get(client.remotePort)
      if (!id || client.remoteAddress !== '127.0.0.1' || tracked.has(client)) throw Error('Missing loopback connection')
      pending.delete(client.remotePort)
      tracked.add(client)
      return id
    },
    latest: () => latest
  }
}

export function observeIdleDelivery(run, deliver, { reconnect = false } = {}) {
  const marker = 'Activity stopped for IDLE ' + run
  const alert = 'Private IDLE alert received ' + run
  const connections = reconnect ? acceptedConnections() : null
  const sessions = new Set()
  let cutoff = 0
  let replacement = 0
  let notice = 'pending'
  let output = ''
  let stopped = false
  let pending
  let delivery
  let arrived = false

  function inject() {
    if (!stopped || !pending || delivery) return
    if (connections) {
      if (!cutoff) {
        cutoff = connections.latest()
        const previous = pending
        pending = undefined
        previous.interrupt()
        return
      }
      if (pending.id <= cutoff) return
      replacement = pending.id
      if (sessions.size !== 1) notice = 'concurrent IDLE'
    }
    pending.selected = true
    delivery = deliver().then(() => null, error => ({ error }))
  }

  return {
    accept: connections?.accept,
    output(chunk) {
      if (stopped && (!connections || notice !== 'pending')) return
      output += chunk.toString()
      if (!stopped && output.includes(marker)) {
        stopped = true
        inject()
      }
      if (connections && notice === 'pending' && output.includes(alert)) {
        notice = arrived ? 'confirmed' : 'early'
      }
      output = output.slice(-Math.max(marker.length, alert.length))
    },
    watch(app, provider) {
      const id = connections?.identify(app)
      let tag
      let active
      function end() {
        sessions.delete(active)
        if (pending === active) pending = undefined
        tag = undefined
        active = undefined
      }
      function closed() {
        if (id === replacement && notice === 'pending') notice = 'closed'
        end()
      }
      app.on('close', closed).on('end', closed)
      provider.on('close', closed).on('end', closed)
      app.on('data', lines(line => {
        if (line.toUpperCase() === 'DONE') end()
        const request = /^([A-Za-z0-9]+) IDLE$/i.exec(line)
        if (request) {
          end()
          tag = request[1]
        }
      }))
      provider.on('data', lines(line => {
        if (/^\* BYE(?: |$)/i.test(line)) return closed()
        if (!tag) return
        const completion = /^([A-Za-z0-9]+) (?:OK|NO|BAD)(?: |$)/i.exec(line)
        if (completion?.[1] === tag) return end()
        if (!active && /^\+(?: |$)/.test(line)) {
          if (replacement && id !== replacement && notice === 'pending') notice = 'other connection'
          active = {
            id, selected: false,
            interrupt() {
              end()
              app.destroy()
              provider.destroy()
            }
          }
          if (connections) sessions.add(active)
          pending = active
          inject()
        } else if (active?.selected && /^\* 2 EXISTS$/i.test(line)) {
          arrived = true
        }
      }))
    },
    async verify() {
      if (connections && !replacement) throw Error('Expected acknowledged background IDLE on a new connection')
      if (!delivery) throw Error('Expected background activity and active IMAP IDLE before delivery')
      const failed = await delivery
      if (failed) throw failed.error
      if (!arrived) throw Error('Missing EXISTS on the original IDLE connection')
      if (connections && notice !== 'confirmed') throw Error('Missing private alert on the replacement connection: ' + notice)
    }
  }
}
