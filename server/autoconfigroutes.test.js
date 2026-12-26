import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import express from 'express'

const part = (element, type) => `<${element} type="${type}"><hostname>${type}.provider.test</hostname><port>993</port><socketType>SSL</socketType></${element}>`
const GOOD = `<c>${part('incomingServer', 'imap')}${part('outgoingServer', 'smtp')}</c>`

let database
let app
let base
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))

before(async () => {
  database = http.createServer((req, res) => {
    const domain = req.url.split('/').pop()
    if (domain === 'good.invalid') return res.end(GOOD)
    if (domain === 'huge.invalid') return res.end(GOOD + ' '.repeat(300_000))
    if (domain === 'moved.invalid') return res.writeHead(302, { location: '/v1.1/good.invalid' }).end()
    res.writeHead(500).end()
  })
  process.env.LEOPOSTA_AUTOCONFIG_URL = `http://127.0.0.1:${await listen(database)}/v1.1/`
  const { default: routes } = await import('./routes/autoconfig.js')
  app = http.createServer(express().use(express.json()).use(routes))
  base = `http://127.0.0.1:${await listen(app)}`
})

after(() => { app.close(); database.close() })

const post = async (email) => {
  const res = await fetch(`${base}/autoconfig`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) })
  return { status: res.status, body: await res.json() }
}

test('answers with the settings of the database', async () => {
  const r = await post('erika@good.invalid')
  assert.equal(r.status, 200)
  assert.equal(r.body.settings.imap.host, 'imap.provider.test')
})

test('refuses what is not an address', async () => {
  for (const email of [undefined, 'erika', 'erika@localhost']) assert.equal((await post(email)).status, 400)
})

test('a failing, oversized or redirecting database is reported as a failed lookup', async () => {
  for (const domain of ['broken.invalid', 'huge.invalid', 'moved.invalid']) {
    const r = await post(`erika@${domain}`)
    assert.equal(r.status, 502, domain)
    assert.match(r.body.error, /could not be looked up/)
  }
})
