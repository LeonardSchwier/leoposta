import { describe, it, expect } from 'vitest'
import { linearTime } from './linearTime'

describe('linearTime', () => {
  it('counts CPU time, so time spent waiting for a busy machine is not mistaken for quadratic work', () => {
    const idle = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
    expect(linearTime((n) => () => idle((n * n) / 100_000), { n: 2_000, runs: 1 }).ok).toBe(true)
  })
})
