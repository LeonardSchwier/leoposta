import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPacer, ceilingFromEnv } from './bandwidth.js'

test('the ceiling is off unless a positive number of KB/s is set', () => {
  assert.equal(ceilingFromEnv({}), 0)
  assert.equal(ceilingFromEnv({ LEOPOSTA_OFFLINE_MAX_KBPS: '0' }), 0)
  assert.equal(ceilingFromEnv({ LEOPOSTA_OFFLINE_MAX_KBPS: 'abc' }), 0)
  assert.equal(ceilingFromEnv({ LEOPOSTA_OFFLINE_MAX_KBPS: '-5' }), 0)
  assert.equal(ceilingFromEnv({ LEOPOSTA_OFFLINE_MAX_KBPS: '100' }), 102400)
})

test('without a ceiling the pacer never waits', async () => {
  const waits = []
  const pace = createPacer({ bytesPerSecond: 0, pause: async (ms) => { waits.push(ms) } })
  await pace(10_000_000)
  assert.deepEqual(waits, [])
})

test('a group of bytes takes at least bytes / rate seconds, counted from when the previous group was due', async () => {
  let clock = 0
  const waits = []
  const pace = createPacer({ bytesPerSecond: 1000, now: () => clock, pause: async (ms) => { waits.push(ms); clock += ms } })
  await pace(2000)
  assert.deepEqual(waits, [2000])
  clock += 500
  await pace(1000)
  assert.deepEqual(waits, [2000, 1000])
})

test('time already spent fetching counts against the wait', async () => {
  let clock = 0
  const waits = []
  const pace = createPacer({ bytesPerSecond: 1000, now: () => clock, pause: async (ms) => { waits.push(ms); clock += ms } })
  clock = 1500
  await pace(1000, 0)
  assert.deepEqual(waits, [])
  clock = 3000
  await pace(1000, 2600)
  assert.deepEqual(waits, [600])
})
