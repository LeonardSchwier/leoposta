import test from 'node:test'
import assert from 'node:assert/strict'
import { androidTiming } from './android-parity-timing.js'

test('accelerated emulators and CI keep their original deadlines and runner arguments', () => {
  for (const env of [{}, { CI: 'true' }, { GITHUB_ACTIONS: 'true' }]) {
    const timing = androidTiming(env)
    assert.equal(timing.mode, 'default')
    assert.deepEqual(timing.args, [])
    for (const ms of [30_000, 120_000, 600_000, 1_080_000, 1_200_000, 1_680_000, 2_400_000]) {
      assert.equal(timing.timeout(ms), ms)
    }
  }
})

test('only an explicit local software emulator uses bounded extra wall time', () => {
  const local = { LEOPOSTA_SOFTWARE_EMULATOR: '1' }
  const timing = androidTiming(local)
  assert.equal(timing.mode, 'software')
  assert.deepEqual(timing.args, ['-e', 'leopostaEmulator', 'software'])
  assert.equal(timing.timeout(30_000), 60_000)
  assert.equal(timing.timeout(1_200_000), 2_400_000)
  assert.equal(timing.timeout(2_400_000), 4_800_000)
  assert.throws(() => androidTiming({ ...local, CI: 'true' }), /local/)
  assert.throws(() => androidTiming({ ...local, GITHUB_ACTIONS: 'true' }), /local/)
  for (const value of ['0', 'true', '2', '1 ', '-1']) {
    assert.throws(() => androidTiming({ LEOPOSTA_SOFTWARE_EMULATOR: value }), /LEOPOSTA_SOFTWARE_EMULATOR/)
  }
})
