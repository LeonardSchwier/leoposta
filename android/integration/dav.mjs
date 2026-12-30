import { readFileSync } from 'node:fs'
import { createServer } from 'node:tls'
import { connect } from 'node:net'
import { spawn } from 'node:child_process'
import { once } from 'node:events'

const dir = process.argv[2]
const tls = { key: readFileSync(dir + '/key.pem'), cert: readFileSync(dir + '/cert.pem') }
const server = createServer(tls, client => {
  const local = connect(6103, '127.0.0.1')
  client.on('error', () => local.destroy())
  local.on('error', () => client.destroy())
  client.pipe(local).pipe(client)
})
server.listen(19894, '127.0.0.1')
await once(server, 'listening')
const root = 'https://127.0.0.1:19894/fixture/'
const headers = { Authorization: 'Basic ' + Buffer.from('fixture:pass').toString('base64'), 'Content-Type': 'application/xml', Depth: '0' }
const principal = await fetch(root, { method: 'PROPFIND', headers, redirect: 'error' })
if (principal.status !== 207) throw Error('principal unavailable')
for (const [kind, component] of [['Contact', ''], ['Event', 'VEVENT'], ['Task', 'VTODO']]) {
  const method = component ? 'MKCALENDAR' : 'MKCOL'
  const body = component
    ? `<c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><c:supported-calendar-component-set><c:comp name="${component}"/></c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>`
    : '<d:mkcol xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav"><d:set><d:prop><d:resourcetype><d:collection/><c:addressbook/></d:resourcetype></d:prop></d:set></d:mkcol>'
  const response = await fetch(root + kind + '/', { method, headers, body, redirect: 'error' })
  if (!response.ok) throw Error(kind + ' setup failed ' + response.status)
}
const test = spawn('java', ['-Djava.net.preferIPv4Stack=true', '-Djavax.net.ssl.trustStore=' + dir + '/trust',
  '-Djavax.net.ssl.trustStorePassword=fixture', '-cp', process.argv[3], 'android/integration/davLive.java'], { stdio: 'inherit' })
const [status] = await once(test, 'exit')
server.close()
process.exitCode = status ?? 1
