import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { deviceJourneys } from './android-parity.js'

const file = 'docs/android-parity.json'
const platforms = ['linux', 'android', 'androidDevice']
const named = value => typeof value === 'string' && value.trim().length > 0
const newReference = (value, previous) => named(value) && value.trim() !== previous?.trim()

function indexFeatures(catalogue, source) {
  if (!Array.isArray(catalogue?.features) || !catalogue.features.length) {
    throw new Error(source + ' catalogue needs a non-empty features array')
  }
  const features = new Map()
  for (const feature of catalogue.features) {
    const id = feature?.id
    if (!named(id) || !/^[a-z]+\.[a-z0-9-]+$/.test(id)) {
      throw new Error(source + ' catalogue has an invalid feature ID')
    }
    const label = source + ' catalogue ' + id
    if (features.has(id)) throw new Error(label + ': duplicate ID')
    for (const field of ['linux', 'android', 'review']) {
      if (field === 'review' && !(field in feature)) continue
      if (feature[field] !== null && !named(feature[field])) throw new Error(label + ': invalid ' + field)
    }
    for (const field of ['androidDevice', 'partial', 'equivalent', 'coverageReview']) {
      if (field in feature && !named(feature[field])) throw new Error(label + ': invalid ' + field)
    }
    if (!deviceJourneys(feature)) throw new Error(label + ': invalid device tests')
    features.set(id, feature)
  }
  return features
}

export function compareCatalogues(previous, current) {
  const base = indexFeatures(previous, 'base')
  const proposed = indexFeatures(current, 'current')
  const errors = []
  for (const id of base.keys()) {
    if (!proposed.has(id)) errors.push(id + ': removed stable ID')
  }
  for (const [id, feature] of proposed) {
    const old = base.get(id)
    if (old) {
      for (const platform of platforms) {
        if (old[platform] && !feature[platform]) errors.push(id + ': lost ' + platform + ' test')
      }
      if (feature.androidDevice && deviceJourneys(old).length > deviceJourneys(feature).length) {
        errors.push(id + ': lost androidDevice test')
      }
      const hadPair = old.linux && (old.android || old.androidDevice)
      if (hadPair && !old.partial && feature.partial && !newReference(feature.coverageReview, old.coverageReview)) {
        errors.push(id + ': reduced paired coverage needs a new coverageReview reference')
      }
    } else {
      if (!feature.linux) errors.push(id + ': new feature needs a Linux test')
      if (!feature.android && !feature.androidDevice) errors.push(id + ': new feature needs an Android test')
      if (feature.partial) errors.push(id + ': new feature has partial coverage')
    }
    if (feature.equivalent) {
      const changed = feature.equivalent.trim() !== old?.equivalent?.trim()
      if (changed && !newReference(feature.review, old?.review)) {
        errors.push(id + ': equivalent needs a new review reference')
      } else if (old?.review && !feature.review) {
        errors.push(id + ': equivalent lost its review reference')
      }
    }
  }
  return errors
}

function readCatalogue(source, read) {
  try {
    return JSON.parse(read())
  } catch {
    throw new Error('Cannot read ' + source + ' catalogue as JSON from ' + file)
  }
}

export function compareWithBase(sha, root = process.cwd()) {
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/i.test(sha) || /^0+$/.test(sha)) {
    throw new Error('Expected a full non-zero Git base SHA')
  }
  const previous = readCatalogue('base ' + sha, () =>
    execFileSync('git', ['show', sha + ':' + file], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }))
  const current = readCatalogue('current', () => readFileSync(join(root, file)))
  return compareCatalogues(previous, current)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const errors = compareWithBase(process.argv[2])
    if (errors.length) {
      console.error(errors.join('\n'))
      process.exitCode = 1
    }
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
