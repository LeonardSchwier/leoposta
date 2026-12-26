import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lookupSettings, mailDomain, fromXml } from './autoconfig.js'
import { linearTime, describeTiming } from '../testing/linearTime.js'

const server = (type, host, port, socket, user = '%EMAILADDRESS%') => `<${type === 'smtp' ? 'outgoingServer' : 'incomingServer'} type="${type}">
  <hostname>${host}</hostname><port>${port}</port><socketType>${socket}</socketType><username>${user}</username>
</${type === 'smtp' ? 'outgoingServer' : 'incomingServer'}>`
const config = (...servers) => `<?xml version="1.0"?><clientConfig version="1.1"><emailProvider id="x">${servers.join('\n')}</emailProvider></clientConfig>`
const GOOD = config(server('pop3', 'pop.provider.test', 995, 'SSL'), server('imap', 'in.provider.test', 993, 'SSL'), server('smtp', 'out.provider.test', 587, 'STARTTLS'))

const notFound = () => Object.assign(new Error('nx'), { code: 'ENOTFOUND' })
const world = ({ db = {}, srv = {}, mx = {} } = {}) => {
  const asked = []
  return {
    asked,
    fetchConfig: async (domain) => { asked.push(`db ${domain}`); if (db[domain] instanceof Error) throw db[domain]; return db[domain] ?? null },
    resolveSrv: async (name) => { asked.push(`srv ${name}`); if (!srv[name]) throw notFound(); return srv[name] },
    resolveMx: async (domain) => { asked.push(`mx ${domain}`); if (!mx[domain]) throw notFound(); return mx[domain] },
  }
}

test('mailDomain takes the domain of an address and refuses anything that is not one', () => {
  assert.equal(mailDomain(' Erika@Provider.TEST '), 'provider.test')
  assert.equal(mailDomain('erika@bücher.test'), 'xn--bcher-kva.test')
  for (const bad of ['', 'erika', 'erika@', 'erika@localhost', 'a@b@c.test', 'x@192.0.2.1', 'x@a.test/../b', 'x@a.test?q=1', 'x@-a.test', `x@${'a'.repeat(300)}.test`, 7, null]) assert.equal(mailDomain(bad), '', String(bad))
})

test('the database answers with IMAP and SMTP and the login name', async () => {
  const w = world({ db: { 'provider.test': GOOD } })
  assert.deepEqual(await lookupSettings('erika@provider.test', w), {
    imap: { host: 'in.provider.test', port: 993, tls: true },
    smtp: { host: 'out.provider.test', port: 587, tls: false },
    username: 'erika@provider.test', source: 'database', elsewhere: [],
  })
  assert.deepEqual(w.asked, ['db provider.test'])
})

test('the local part is used when the provider asks for it, and unencrypted servers are skipped', async () => {
  const xml = config(server('imap', 'plain.provider.test', 143, 'plain'), server('imap', 'in.provider.test', 143, 'STARTTLS', '%EMAILLOCALPART%'), server('smtp', 'out.provider.test', 465, 'SSL'))
  const found = await lookupSettings('erika@provider.test', world({ db: { 'provider.test': xml } }))
  assert.deepEqual(found.imap, { host: 'in.provider.test', port: 143, tls: false })
  assert.equal(found.username, 'erika')
  assert.equal(await lookupSettings('erika@provider.test', world({ db: { 'provider.test': config(server('imap', 'in.provider.test', 143, 'plain'), server('smtp', 'out.provider.test', 25, 'plain')) } })), null)
})

test('hosts that are addresses, paths or placeholders, and bad ports, are not taken over', async () => {
  for (const [host, port] of [['192.0.2.1', 993], ['in.provider.test/x', 993], ['in.%EMAILDOMAIN%.x y', 993], ['localhost', 993], ['in.provider.test', 0], ['in.provider.test', 70000]]) {
    const xml = config(server('imap', host, port, 'SSL'), server('smtp', 'out.provider.test', 465, 'SSL'))
    assert.equal(await lookupSettings('erika@provider.test', world({ db: { 'provider.test': xml } })), null, `${host}:${port}`)
  }
})

test('without a database entry the DNS service records are used, the best one first', async () => {
  const w = world({ srv: {
    '_imaps._tcp.own.test': [{ name: 'backup.own.test', port: 993, priority: 20, weight: 0 }, { name: 'in.own.test', port: 993, priority: 10, weight: 0 }],
    '_submission._tcp.own.test': [{ name: 'out.own.test', port: 587, priority: 1, weight: 0 }],
  } })
  assert.deepEqual(await lookupSettings('erika@own.test', w), {
    imap: { host: 'in.own.test', port: 993, tls: true },
    smtp: { host: 'out.own.test', port: 587, tls: false },
    username: 'erika@own.test', source: 'dns', elsewhere: [],
  })
})

test('a domain hosted elsewhere is found through its mail exchanger and named as elsewhere', async () => {
  const w = world({ db: { 'provider.test': GOOD }, mx: { 'own.test': [{ exchange: 'mx2.in.provider.test', priority: 5 }] } })
  const found = await lookupSettings('erika@own.test', w)
  assert.equal(found.imap.host, 'in.provider.test')
  assert.equal(found.source, 'mx')
  assert.deepEqual(found.elsewhere, ['in.provider.test', 'out.provider.test'])
})

test('nothing found is null, and a failing lookup is reported instead of being called nothing', async () => {
  assert.equal(await lookupSettings('erika@own.test', world()), null)
  await assert.rejects(lookupSettings('erika@own.test', world({ db: { 'own.test': new Error('offline') } })), /offline/)
  const found = await lookupSettings('erika@own.test', world({ db: { 'own.test': new Error('offline') }, srv: {
    '_imaps._tcp.own.test': [{ name: 'in.own.test', port: 993, priority: 1, weight: 0 }],
    '_submissions._tcp.own.test': [{ name: 'out.own.test', port: 465, priority: 1, weight: 0 }],
  } }))
  assert.equal(found.source, 'dns')
})

test('a hostile configuration file is read in linear time', () => {
  for (const piece of ['<incomingServer type="imap"><hostname>', '<incomingServer type="imap"></incomingServer>', '<!--', '<authentication>']) {
    const timing = linearTime((n) => {
      const xml = `<incomingServer type="imap">${piece.repeat(n / 10)}</incomingServer>`
      return () => fromXml(xml, 'erika@own.test')
    })
    assert.ok(timing.ok, `${piece}: ${describeTiming(timing)}`)
  }
})

test('commented-out servers and servers that take no password are not offered', () => {
  const smtp = server('smtp', 'out.provider.test', 465, 'SSL')
  const oauth = server('imap', 'oauth.provider.test', 993, 'SSL').replace('</incomingServer>', '<authentication>OAuth2</authentication></incomingServer>')
  const usual = server('imap', 'in.provider.test', 993, 'SSL').replace('</incomingServer>', '<authentication>OAuth2</authentication><authentication>password-cleartext</authentication></incomingServer>')
  const commented = `<!-- ${server('imap', 'old.provider.test', 993, 'SSL')} -->`
  assert.equal(fromXml(config(commented, oauth, usual, smtp), 'erika@provider.test').imap.host, 'in.provider.test')
  assert.equal(fromXml(config(oauth, smtp), 'erika@provider.test'), null)
})
