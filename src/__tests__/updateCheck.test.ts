import { describe, it, expect } from 'vitest'
import { restartNeeded, dueForCheck, CHECK_EVERY_MS } from '../lib/updateCheck'

describe('restartNeeded', () => {
  it('only when an installed app runs an older version than the one installed now, and it was not put off', () => {
    expect(restartNeeded({ running: '0596f49837a8', installed: 'b64fa4e6bf32' }, '')).toBe('b64fa4e6bf32')
    expect(restartNeeded({ running: 'b64fa4e6bf32', installed: 'b64fa4e6bf32' }, '')).toBeNull()
    expect(restartNeeded({ running: '', installed: '' }, '')).toBeNull()
    expect(restartNeeded({ running: '0596f49837a8', installed: '' }, '')).toBeNull()
    expect(restartNeeded({ running: '0596f49837a8', installed: 'b64fa4e6bf32' }, 'b64fa4e6bf32')).toBeNull()
    expect(restartNeeded({ running: '0596f49837a8', installed: 'c0ffee123456' }, 'b64fa4e6bf32')).toBe('c0ffee123456')
  })
})

describe('dueForCheck', () => {
  it('at most every ten minutes, and right away the first time', () => {
    expect(dueForCheck(1_000, null)).toBe(true)
    expect(dueForCheck(1_000 + CHECK_EVERY_MS - 1, 1_000)).toBe(false)
    expect(dueForCheck(1_000 + CHECK_EVERY_MS, 1_000)).toBe(true)
    expect(dueForCheck(500, 1_000)).toBe(true)
    expect(CHECK_EVERY_MS).toBe(10 * 60 * 1000)
  })
})
