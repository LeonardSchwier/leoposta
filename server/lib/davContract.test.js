import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listAddressBooks, listCalendars, listTaskLists } from './davCollections.js'

const contract = JSON.parse(readFileSync(new URL('../../docs/contracts/dav-collections.json', import.meta.url), 'utf8'))
assert.equal(contract.version, 1)
const namespaces = Object.entries(contract.namespaces).map(([key, uri]) => `xmlns:${key}="${uri}"`).join(' ')
const selectors = { VCARD: listAddressBooks, VEVENT: listCalendars, VTODO: listTaskLists }

for (const fixture of contract.cases) {
  const children = fixture.responses.map(row => `<d:response>${row}</d:response>`).join('')
  const body = `<d:multistatus ${namespaces}>${children}</d:multistatus>`
  for (const [component, expected] of Object.entries(fixture.expected)) {
    test(`DAV contract ${fixture.id} ${component}`, async () => {
      const account = {}
      const home = new URL(fixture.home, contract.root)
      const dav = {
        async resolveBase(owner, kind) {
          assert.equal(owner, account)
          assert.equal(kind, component === 'VCARD' ? 'cards' : 'calendar')
          return { basePath: home.pathname }
        },
        async request(method, path, properties, data, owner) {
          assert.equal(method, 'PROPFIND')
          assert.equal(path, home.pathname)
          assert.equal(owner, account)
          assert.match(properties, /resourcetype/)
          if (component !== 'VCARD') assert.match(properties, /supported-calendar-component-set/)
          return { body }
        }
      }
      const rows = await selectors[component](account, dav)
      assert.deepEqual(rows.map(({ href, displayname }) => {
        const url = new URL(href, home)
        assert.equal(url.origin, home.origin)
        return [url.pathname.replace(/\/*$/, '/'), displayname]
      }), expected)
    })
  }
}
