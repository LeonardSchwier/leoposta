import { Router } from 'express'
import { after, cancel, every, stop } from '../lib/timers.js'
import { resolveAccount } from '../lib/state.js'
import { createImapClient } from '../lib/imap.js'

export function createIdleRouter({
  createClient = createImapClient,
  resolve = resolveAccount,
  heartbeatMs = 25000,
  quietMs = 1000
} = {}) {
  const router = Router()

  router.get('/idle', async (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive'
    })
    const send = (chunk) => {
      if (!res.writableEnded && !res.destroyed) res.write(chunk)
    }
    send('event: connected\ndata: {"status":"connected"}\n\n')

    const acct = resolve(req)
    if (!acct) {
      send('event: error\ndata: {"error":"No account configured"}\n\n')
      res.end()
      return
    }

    let client
    let lock
    let heartbeat
    let closed = false
    let ready = false

    const cooling = new Map()
    const held = new Set()
    const update = (type) => {
      if (cooling.has(type)) {
        held.add(type)
        return
      }
      send(`event: mailbox-update\ndata: {"type":"${type}"}\n\n`)
      cooling.set(type, after(quietMs, () => {
        cooling.delete(type)
        if (held.delete(type)) update(type)
      }))
    }

    const teardown = () => {
      stop(heartbeat)
      for (const handle of cooling.values()) cancel(handle)
      cooling.clear()
      if (lock) {
        const l = lock
        lock = undefined
        try { l.release() } catch (e) {}
      }
      if (client) {
        const c = client
        client = undefined
        try { Promise.resolve(c.logout()).catch(() => {}) } catch (e) {}
      }
    }

    const onClose = () => {
      closed = true
      if (ready) return teardown()
      if (client) {
        try { client.close() } catch (e) {}
      }
    }
    res.on('close', onClose)

    try {
      client = createClient(acct)
      await client.connect()
      if (closed) return teardown()
      lock = await client.getMailboxLock('INBOX')
      if (closed) return teardown()
    } catch (err) {
      send(`event: error\ndata: ${JSON.stringify({ error: err.message })}\n\n`)
      res.end()
      teardown()
      return
    }

    client.on('exists', () => update('new-messages'))
    client.on('expunge', () => update('expunge'))
    client.on('flags', () => update('flags'))
    const onImapClose = () => {
      try { res.end() } catch (e) {}
      teardown()
    }
    client.on('close', onImapClose)

    heartbeat = every(heartbeatMs, () => send(': keepalive\n\n'))
    ready = true
    send('event: ready\ndata: {"status":"idle"}\n\n')

    client.idle().catch(() => {
      try { res.end() } catch (e) {}
      teardown()
    })
  })

  return router
}

export default createIdleRouter()
