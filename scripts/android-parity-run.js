import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { SaxesParser } from 'saxes'
import { deviceJourneys } from './android-parity.js'

export function verifyRevision(expected, actual) {
  if (!/^[a-f0-9]{40}$/.test(expected) || expected !== actual) throw Error('Checkout does not match workflow revision')
}

export function desktopCases(report) {
  return playwrightCases(report, 'desktop')
}

function playwrightCases(report, project) {
  if (report.errors?.length || !Array.isArray(report.suites)) throw Error('Invalid Playwright run')
  const cases = []
  function visit(suite, file) {
    for (const spec of suite.specs ?? []) {
      if (!file || !spec.title || spec.tests.length !== 1) throw Error('Ambiguous Playwright case')
      const [run] = spec.tests
      if (run.projectName !== project) throw Error('Unexpected Playwright project')
      const ok = run.expectedStatus === 'passed' && run.results.length === 1 && run.results[0].status === 'passed'
      cases.push({ id: basename(file) + '#' + spec.title, status: ok ? 'passed' : 'failed' })
    }
    for (const child of suite.suites ?? []) visit(child, child.file ?? file)
  }
  for (const suite of report.suites) visit(suite, suite.file)
  return cases
}

export function gradleCases(files) {
  const cases = []
  for (const xml of files) {
    const parser = new SaxesParser()
    let current
    parser.on('doctype', () => { throw Error('Unexpected document type') })
    parser.on('opentag', ({ name, attributes }) => {
      if (name === 'testcase') {
        if (current || !attributes.classname || !attributes.name) throw Error('Invalid Gradle result')
        current = { id: attributes.classname + '.' + attributes.name, status: 'passed' }
      } else if (current && ['error', 'failure', 'skipped'].includes(name)) current.status = 'failed'
    })
    parser.on('closetag', ({ name }) => {
      if (name === 'testcase') {
        cases.push(current)
        current = undefined
      }
    })
    parser.write(xml).close()
  }
  return cases
}

const delivery = [
  'PASS: IMAP rejected the untrusted test certificate',
  'PASS: SMTP rejected the untrusted test certificate',
  'PASS: certificate name mismatch rejected',
  'PASS: STARTTLS for submission and IMAP filing',
  'PASS: configured sender alias delivered',
  'PASS: UID mapping, partial read, bulk star, reversible archive',
  'PASS: folder create/rename/delete, unread, move, archive, search, trash',
  'PASS: IMAP IDLE, TLS delivery, Sent copy, read, star, download',
  'PASS: SMTP refusal, lost acknowledgement and missing Sent folder',
  'PASS: lock during IMAP filing keeps one reply without starting APPEND',
  'PASS: attachment limits, eight files totaling 1 MiB and Unicode body',
  'PASS: valid reply threading and no duplicate deliveries',
  'PASS: deliberate resend keeps the same outbound Message-ID and separate reply headers',
  'PASS: offline copy uses delivery dates in three zones and keeps the source unread',
  'PASS: mailbox order starts at either end without changing identities or flags',
  'PASS: exact contact mail across folders, private sent copy and unread state',
  'PASS: IMAP search refusal reported for the affected folder only',
  'PASS: folder search matches To and reports rejection without local fallback'
]

export function integrationCases(output) {
  for (const layout of ['slash', 'dot']) {
    const lines = output[layout].split(/\r?\n/)
    const missing = delivery.filter(line => !lines.includes(line))
    if (missing.length) throw Error('Missing Delivery assertions: ' + layout + ' ' + missing.join(', '))
  }
  const cases = [{ id: 'Delivery.main', status: 'passed' }]
  const davLines = new Set(output.dav.split(/\r?\n/))
  if (!davLines.has('Contact photo, multiple values, birthday and conflict checks passed')) {
    throw Error('Missing Radicale assertions: contact fields')
  }
  cases.push({ id: 'DavLive.main.contactFields', status: 'passed' })
  if (!davLines.has('Weekly task advancement, step reopening, reminder and stale write checks passed')) {
    throw Error('Missing Radicale assertions: task details')
  }
  cases.push({ id: 'DavLive.main.taskDetails', status: 'passed' })
  if (!davLines.has('Calendar homes, task-list creation and independent collection selection passed')) {
    throw Error('Missing Radicale assertions: collection selection')
  }
  cases.push({ id: 'DavLive.main.collections', status: 'passed' })
  if (!davLines.has('Offline contact receipt, concurrent calendar edit and conditional task update passed')) {
    throw Error('Missing Radicale assertions: offline DAV')
  }
  cases.push({ id: 'DavLive.main.offline', status: 'passed' })
  if (!davLines.has('Mail calendar personal copy, conditional update, removal and independent edit passed')) {
    throw Error('Missing Radicale assertions: calendar invitations')
  }
  cases.push({ id: 'DavLive.main.mailCalendar', status: 'passed' })
  if (!davLines.has('Conditional DAV writes stop on HTTP 503 with Retry-After zero')) {
    throw Error('Missing Radicale assertions: no automatic mutation retries')
  }
  for (const kind of ['Contact', 'Event', 'Task']) {
    if (!davLines.has(kind + ' create, edit, stale deletion rejection and delete passed')) {
      throw Error('Missing Radicale assertions: ' + kind)
    }
    cases.push({ id: 'DavLive.main.' + kind, status: 'passed' })
  }
  for (const kind of ['Contact', 'Event']) {
    if (!davLines.has(kind + ' live file import, re-export and duplicate prevention passed')) {
      throw Error('Missing Radicale assertions: files ' + kind)
    }
    cases.push({ id: 'DavLive.main.files.' + kind, status: 'passed' })
  }
  return cases
}

export function desktopArgs(features) {
  const files = new Set()
  const titles = new Set()
  for (const { linux } of features) {
    if (linux === null) continue
    const [file, ...title] = linux.split('#')
    if (!/^[a-z0-9-]+\.spec\.ts$/.test(file) || !title.join('#').trim()) throw Error('Invalid Playwright mapping')
    files.add(file)
    titles.add(title.join('#').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  }
  if (!titles.size) throw Error('No Playwright mappings')
  return ['--project=desktop', '--reporter=json', ...files, '--grep', '(?:' + [...titles].join('|') + ')$']
}

function requireCases(features, platform, results) {
  const seen = new Set()
  for (const result of results) {
    if (!result.id || result.status !== 'passed' || seen.has(result.id)) {
      throw Error(platform + ': failed, skipped or ambiguous case')
    }
    seen.add(result.id)
  }
  for (const feature of features) {
    if (feature[platform] !== null && !seen.has(feature[platform])) {
      throw Error(feature.id + ': mapped ' + platform + ' case did not run')
    }
  }
}

export function requireMappedCases(features, reports) {
  for (const platform of ['linux', 'android']) requireCases(features, platform, reports[platform])
}

export function deviceEvidence(report, features, sha) {
  verifyRevision(sha, report?.config?.metadata?.revision)
  const cases = playwrightCases(report, 'android-device')
  const mapped = features.flatMap(feature => {
    const journeys = deviceJourneys(feature)
    if (!journeys) throw Error(feature.id + ': invalid device mappings')
    return journeys.map(androidDevice => ({ id: feature.id, androidDevice }))
  })
  if (!mapped.length) throw Error('Missing device mappings')
  requireCases(mapped, 'androidDevice', cases)
  return { sha, cases }
}

function execute(command, args, extra = {}) {
  const result = spawnSync(command, args, {
    env: { ...process.env, ...extra }, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024
  })
  if (result.error || result.status !== 0) throw Error(command + ' failed, status ' + result.status)
  return result.stdout
}

function run() {
  const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  const sha = process.env.GITHUB_SHA ?? head()
  function verify() {
    verifyRevision(sha, head())
    execute('git', ['diff', '--quiet', 'HEAD', '--'])
    if (execute('git', ['ls-files', '--others', '--exclude-standard']).trim()) throw Error('Untracked source files')
  }
  verify()
  const { features } = JSON.parse(readFileSync('docs/android-parity.json'))
  const deviceFile = process.env.ANDROID_DEVICE_REPORT
  const device = deviceFile ? deviceEvidence(JSON.parse(readFileSync(deviceFile, 'utf8')), features, sha) : undefined
  if (device) console.log('Android emulator: ' + device.cases.length + ' passed (selected device journeys only)')
  const temp = mkdtempSync(join(tmpdir(), 'android-parity-'))
  try {
    const json = join(temp, 'desktop.json')
    console.log('Running mapped desktop Playwright scenarios on the isolated slash stack')
    execute('npm', ['run', 'test:e2e:real', '--', ...desktopArgs(features)], {
      E2E_STACK_ID: '91', E2E_LAYOUTS: 'slash', PLAYWRIGHT_JSON_OUTPUT_FILE: json
    })
    const linux = { sha, scope: 'desktop Chromium, Linux backend, slash', cases: desktopCases(JSON.parse(readFileSync(json))) }
    console.log('Running Android release unit tests on the host JVM')
    const since = Date.now()
    execute('android/gradlew', ['-p', 'android', 'testReleaseUnitTest', '--rerun-tasks'])
    const results = 'android/app/build/test-results/testReleaseUnitTest'
    const xml = readdirSync(results).filter(f => /^TEST-.*\.xml$/.test(f)).map(f => {
      const file = join(results, f)
      if (statSync(file).mtimeMs < since) throw Error('Stale JUnit result')
      return readFileSync(file, 'utf8')
    })
    const units = gradleCases(xml)
    if (!units.length) throw Error('Missing Gradle test results')
    console.log('Running host-JVM delivery (slash and dot), CardDAV and CalDAV providers')
    const integration = integrationCases({
      slash: execute('bash', ['android/integration/run.sh', 'slash']),
      dot: execute('bash', ['android/integration/run.sh', 'dot']),
      dav: execute('bash', ['android/integration/dav.sh'])
    })
    verify()
    const android = { sha, scope: 'host JVM unit and provider integration only', device: false,
      deviceEvidence: device, cases: [...units, ...integration] }
    requireMappedCases(features, { linux: linux.cases, android: android.cases })
    for (const [platform, report] of Object.entries({ linux, android })) {
      if (!report.cases.length) throw Error(platform + ': empty run')
      console.log(platform + ': ' + report.cases.length + ' passed (' + report.scope + ')')
      writeFileSync(join(temp, platform + '.json'), JSON.stringify(report), { mode: 0o600 })
    }
    const result = spawnSync(process.execPath, ['scripts/android-parity.js', join(temp, 'linux.json'), join(temp, 'android.json')],
      { stdio: 'inherit', env: { ...process.env, GITHUB_SHA: sha } })
    process.exitCode = result.status ?? 1
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) run()
