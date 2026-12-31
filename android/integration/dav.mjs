import { readFileSync } from 'node:fs'
import { createServer } from 'node:tls'
import { createServer as serveHttps } from 'node:https'
import { connect } from 'node:net'
import { spawn } from 'node:child_process'
import { once } from 'node:events'

const shared = JSON.parse(readFileSync(new URL('../../docs/contracts/dav-offline.json', import.meta.url), 'utf8'))
const { contact, event, task } = shared
const examples = [
  contact.title, contact.edited, contact.notes, contact.newNotes,
  event.title, event.edited, '', event.remote,
  task.title, task.edited, task.notes, task.newNotes,
]
if (shared.version !== 1 || examples.some(value => typeof value !== 'string' || value.length > 256)) {
  throw Error('Invalid offline DAV contract')
}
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
const attempts = { PUT: 0, DELETE: 0, MKCALENDAR: 0 }
const busy = serveHttps(tls, async (request, response) => {
  request.resume()
  await once(request, 'end')
  if (request.method === 'PUT' || request.method === 'DELETE' || request.method === 'MKCALENDAR') {
    attempts[request.method]++
    response.writeHead(503, { 'Retry-After': '0' }).end()
    return
  }
  const self = '<d:response><d:href>/files/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>'
  response.writeHead(207, { 'Content-Type': 'application/xml' }).end(
    '<d:multistatus xmlns:d="DAV:">' + (request.method === 'PROPFIND' ? self : '') + '</d:multistatus>')
})
busy.listen(0, '127.0.0.1')
await once(busy, 'listening')
const test = spawn('java', ['-Djava.net.preferIPv4Stack=true', '-Djavax.net.ssl.trustStore=' + dir + '/trust',
  '-Djavax.net.ssl.trustStorePassword=fixture', '-cp', process.argv[3], 'android/integration/davLive.java',
  String(busy.address().port), ...examples], { stdio: 'inherit' })
const [status] = await once(test, 'exit')
busy.close()
server.close()
if (status === 0) {
  if (attempts.PUT !== 2 || attempts.DELETE !== 1) {
    throw Error('Unexpected DAV writes after 503: PUT=' + attempts.PUT + ' DELETE=' + attempts.DELETE)
  }
  if (attempts.MKCALENDAR !== 1) throw Error('Unexpected task-list writes after 503: ' + attempts.MKCALENDAR)
  console.log('Conditional DAV writes stop on HTTP 503 with Retry-After zero')
}
process.exitCode = status ?? 1
