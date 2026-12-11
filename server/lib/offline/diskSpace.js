import fs from 'node:fs'

const GIB = 1024 ** 3
const configured = Number(process.env.LEOPOSTA_OFFLINE_MIN_FREE_BYTES)
export const FLOOR_BYTES = Number.isFinite(configured) && configured >= 0 && process.env.LEOPOSTA_OFFLINE_MIN_FREE_BYTES ? configured : 2 * GIB

export function hasFreeSpace(dir, { statfs = fs.statfsSync, floorBytes = FLOOR_BYTES } = {}) {
  try {
    const s = statfs(dir)
    return Number(s.bavail) * Number(s.bsize) > floorBytes
  } catch {
    return true
  }
}
