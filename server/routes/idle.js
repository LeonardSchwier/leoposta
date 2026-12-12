import { Router } from 'express'
import { every, stop } from '../lib/timers.js'
import { resolveAccount } from '../lib/state.js'
import { createImapClient } from '../lib/imap.js'

export function createIdleRouter({
  createClient = createImapClient,
  resolve = resolveAccount,
  heartbeatMs = 25000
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

    const teardown = () => {
      stop(heartbeat)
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

    client.on('exists', () => send('event: mailbox-update\ndata: {"type":"new-messages"}\n\n'))
    client.on('expunge', () => send('event: mailbox-update\ndata: {"type":"expunge"}\n\n'))
    client.on('flags', () => send('event: mailbox-update\ndata: {"type":"flags"}\n\n'))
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
