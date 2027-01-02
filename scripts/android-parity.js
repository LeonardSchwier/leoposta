import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const named = value => typeof value === 'string' && value.trim().length > 0

export function deviceJourneys(feature) {
  if (!('androidDevice' in feature) && !('additionalDeviceTests' in feature)) return []
  const extra = 'additionalDeviceTests' in feature ? feature.additionalDeviceTests : []
  if (!Array.isArray(extra) || ('additionalDeviceTests' in feature && !extra.length)) return null
  const required = [feature.androidDevice, ...extra]
  return required.every(named) && new Set(required).size === required.length ? required : null
}

function passingCases(platform, report, sha, failures) {
  const passed = new Set()
  if (!Array.isArray(report?.cases) || !report.cases.length) {
    failures.push(platform + ': empty report')
    return passed
  }
  if (report.sha !== sha) {
    failures.push(platform + ': wrong revision')
    return passed
  }
  const seen = new Set()
  for (const result of report.cases) {
    if (!named(result?.id)) {
      failures.push(platform + ': invalid case id')
      continue
    }
    if (seen.has(result.id) || result.status !== 'passed') passed.delete(result.id)
    else passed.add(result.id)
    seen.add(result.id)
  }
  return passed
}

export function check(catalogue, linuxResults, androidResults, sha) {
  if (!Array.isArray(catalogue) || !catalogue.length) return ['empty catalogue']
  if (typeof sha !== 'string' || !/^[a-f0-9]{40}$/.test(sha)) return ['invalid revision']
  const failures = []
  const selected = androidResults?.deviceEvidence
  if (androidResults?.device !== true) failures.push(selected
    ? 'android: incomplete device coverage (selected journeys only)'
    : 'android: device execution missing (host JVM only)')
  const deviceCases = selected ? passingCases('android device', selected, sha, failures) : new Set()
  const platforms = {
    linux: passingCases('linux', linuxResults, sha, failures),
    android: passingCases('android', androidResults, sha, failures)
  }
  const ids = new Set()
  for (const feature of catalogue) {
    if (!named(feature?.id)) {
      failures.push('invalid feature id')
      continue
    }
    const { id } = feature
    if ('partial' in feature) failures.push(id + ': partial scenario coverage')
    if (ids.has(id)) failures.push(id + ': duplicate id')
    ids.add(id)
    if ('equivalent' in feature && (!named(feature.equivalent) || !named(feature.review))) {
      failures.push(id + ': unreviewed equivalent')
    }
    const required = deviceJourneys(feature)
    if (!required || required.some(name => !deviceCases.has(name))) {
      failures.push(id + ': android device missing or not passed')
    }
    for (const [platform, passed] of Object.entries(platforms)) {
      const scenario = feature[platform]
      if (platform === 'android' && scenario === null && 'androidDevice' in feature) continue
      if (!named(scenario)) failures.push(id + ': ' + platform + ' unmapped')
      else if (!passed.has(scenario)) failures.push(id + ': ' + platform + ' missing or not passed')
    }
  }
  return failures.sort()
}

export function exitStatus(failures, reportOnly) {
  return failures.length && reportOnly !== 'true' ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [linux, android] = process.argv.slice(2)
  const read = path => path ? JSON.parse(readFileSync(path, 'utf8')) : null
  const catalogue = read('docs/android-parity.json')
  const inventory = createHash('sha256').update(readFileSync('docs/features.md')).digest('hex')
  if (inventory !== catalogue.inventorySha256) throw new Error('Review changed feature inventory and update catalogue')
  const failures = check(catalogue.features, read(linux), read(android), process.env.GITHUB_SHA)
  console.log('Android parity gaps: ' + failures.length)
  for (const failure of failures) console.log('  ' + failure)
  process.exitCode = exitStatus(failures, process.env.ANDROID_PARITY_REPORT_ONLY)
}
