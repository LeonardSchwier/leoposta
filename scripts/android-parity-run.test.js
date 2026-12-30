import test from 'node:test'
import assert from 'node:assert/strict'
import { desktopCases, gradleCases, integrationCases, desktopArgs, verifyRevision } from './android-parity-run.js'

const make = (...statuses) => ({
  suites: [{ file: 'nested/one.spec.ts', suites: [{ specs: [
    { title: 'works', tests: [{ projectName: 'desktop', expectedStatus: 'passed', results: statuses.map(status => ({ status })) }] }
  ] }] }], errors: []
})

test('normalizes only actual passing desktop results, rejecting failures, skips, retries and wrong projects', () => {
  assert.deepEqual(desktopCases(make('passed')), [{ id: 'one.spec.ts#works', status: 'passed' }])
  for (const statuses of [['failed'], ['skipped'], [], ['failed', 'passed']]) {
    assert.equal(desktopCases(make(...statuses))[0].status, 'failed')
  }
  const wrong = make('passed')
  wrong.suites[0].suites[0].specs[0].tests[0].projectName = 'pwa'
  assert.throws(() => desktopCases(wrong))
  assert.throws(() => desktopCases({ ...make('passed'), errors: [{}] }))
})

test('JUnit cases use the class and method, never the suite result or device name', () => {
  const cases = gradleCases(['<testsuite><testcase classname="a.B" name="one"/><testcase classname="a.B" name="two"><skipped/></testcase><testcase classname="a.B" name="three"><failure/></testcase></testsuite>'])
  assert.deepEqual(cases.map(c => c.status), ['passed', 'failed', 'failed'])
  assert.equal(cases[0].id, 'a.B.one')
  assert.throws(() => gradleCases(['<testsuite><testcase>']))
})

test('integration proof requires every layout and completion marker', () => {
  assert.throws(() => integrationCases({ slash: '', dot: '', dav: '' }))
  const line = 'PASS: IMAP IDLE, TLS delivery, Sent copy, read, star, download'
  assert.throws(() => integrationCases({ slash: line, dot: '', dav: '' }))
})

test('runner selects mapped filenames and literal titles only, and rejects a different checkout', () => {
  const args = desktopArgs([{ linux: 'one.spec.ts#a (literal) + a?' }, { linux: null }])
  assert.ok(args.includes('--project=desktop'))
  assert.ok(args.includes('one.spec.ts'))
  const filter = new RegExp(args[args.indexOf('--grep') + 1])
  assert.ok(filter.test('desktop one.spec.ts a (literal) + a?'))
  assert.ok(!filter.test('desktop one.spec.ts a literal'))
  assert.throws(() => verifyRevision('a'.repeat(40), 'b'.repeat(40)))
})
test('catalogue selects actual Linux fixtures and JVM classes, scoped host runs do not establish device parity', async () => {
  const { readFileSync, readdirSync } = await import('node:fs')
  const { check } = await import('./android-parity.js')
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  const unitDir = 'android/app/src/test/java/org/schwier/leoposta'
  const source = readdirSync(unitDir).filter(name => name.endsWith('.kt'))
    .map(name => readFileSync(unitDir + '/' + name, 'utf8')).join('\n')
  for (const { linux, android } of features) {
    if (linux) {
      const [file, ...title] = linux.split('#')
      const spec = readFileSync('tests/e2e-real/' + file, 'utf8')
      assert.ok(spec.includes(title.join('#').replaceAll('\\', '\\\\').replaceAll("'", "\\'")), linux)
    }
    if (!android) continue
    if (android === 'Delivery.main') {
      assert.match(readFileSync('android/integration/Delivery.java', 'utf8'), /static void main/)
    } else if (android.startsWith('DavLive.main.')) {
      assert.ok(readFileSync('android/integration/davLive.java', 'utf8').includes('case ' + android.split('.').at(-1)))
    } else {
      const [name, method] = android.split('.').slice(-2)
      const fixture = source.split('class ' + name + ' ')[1]?.split('\nclass ')[0]
      assert.ok(fixture?.includes('fun ' + method + '('), android)
    }
  }
  const both = features.filter(f => f.linux && f.android)
  assert.ok(both.length > 10)
  const sha = 'a'.repeat(40)
  const host = { sha, device: false, cases: [{ id: 'B', status: 'passed' }] }
  const desktop = { sha, cases: [{ id: 'A', status: 'passed' }] }
  assert.ok(check([{ id: 'one', linux: 'A', android: 'B' }], desktop, host, sha)
    .some(message => message.includes('device')))
})
test('new mappings must run even in informational mode; passing a suite cannot replace a missing method', async () => {
  const { requireMappedCases } = await import('./android-parity-run.js')
  const rows = [{ id: 'm', linux: 'a', android: 'b' }, { id: 'gap', linux: null, android: null }]
  const result = id => ({ id, status: 'passed' })
  assert.throws(() => requireMappedCases(rows, { linux: [result('a')], android: [result('x')] }))
  assert.throws(() => requireMappedCases(rows, { linux: [result('a')], android: [result('b'), result('b')] }))
  assert.doesNotThrow(() => requireMappedCases(rows, { linux: [result('a')], android: [result('b')] }))
})

test('real provider assertions include negative TLS validation and per-type DAV checks', () => {
  const lines = [
    'PASS: certificate name mismatch rejected',
    'PASS: STARTTLS for submission and IMAP filing',
    'PASS: configured sender alias delivered',
    'PASS: UID mapping, partial read, bulk star, reversible archive',
    'PASS: folder create/rename/delete, unread, move, archive, search, trash',
    'PASS: IMAP IDLE, TLS delivery, Sent copy, read, star, download'
  ]
  const output = {
    slash: lines.join('\n'), dot: lines.join('\n'),
    dav: ['Contact', 'Event', 'Task'].map(kind => kind + ' create, edit, stale deletion rejection and delete passed').join('\n')
  }
  assert.equal(integrationCases(output).length, 4)
  assert.throws(() => integrationCases({ ...output, dot: lines.slice(1).join('\n') }))
  assert.throws(() => integrationCases({ ...output, dav: output.dav.split('\n')[0] }))
})
