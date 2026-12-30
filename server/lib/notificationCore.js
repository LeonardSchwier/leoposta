import { existsSync, readFileSync } from 'node:fs'

const binary = new URL('./leoposta_core.wasm', import.meta.url)
export const shared = existsSync(binary)
const next = shared
  ? new WebAssembly.Instance(new WebAssembly.Module(readFileSync(binary))).exports.next_uid
  : null

export function advance(previous, validity, oldValidity, latest) {
  if (![previous, validity, oldValidity, latest].every(Number.isSafeInteger)) return -1
  if (shared) return Number(next(BigInt(previous), BigInt(validity), BigInt(oldValidity), BigInt(latest)))
  return validity >= 1 && validity <= 0xffffffff && validity === oldValidity &&
    previous >= 0 && latest > previous && latest <= 0xffffffff ? latest : -1
}
