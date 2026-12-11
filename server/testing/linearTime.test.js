import { test } from 'node:test'
import assert from 'node:assert/strict'
import { linearTime } from './linearTime.js'

const spin = (units) => { let x = 0; for (let i = 0; i < units; i++) x += i % 7; return x }

test('linearTime passes linear work and fails quadratic work, whatever the machine speed', () => {
  assert.equal(linearTime((n) => () => spin(n * 200), { n: 20_000 }).ok, true)
  assert.equal(linearTime((n) => () => { for (let i = 0; i < n; i++) spin(n) }, { n: 2_000 }).ok, false)
})

test('linearTime: anything that stays under the floor at 4n passes (cannot be quadratic at that size)', () => {
  assert.equal(linearTime(() => () => spin(10), { n: 1000 }).ok, true)
})

test('linearTime counts CPU time, so time spent waiting for a busy machine is not mistaken for quadratic work', () => {
  const idle = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  const result = linearTime((n) => () => idle((n * n) / 100_000), { n: 2_000, runs: 1 })
  assert.equal(result.ok, true)
})
