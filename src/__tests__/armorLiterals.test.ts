import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === '__tests__' ? [] : sources(p)
    return /\.(svelte|ts)$/.test(e.name) ? [p] : []
  })
}

describe('app sources', () => {
  it('contain no full PGP key block header, which secret scanners report as a leaked key', () => {
    const offenders = sources('src').filter((f) => /-----BEGIN PGP (PRIVATE|PUBLIC) KEY BLOCK-----/.test(fs.readFileSync(f, 'utf8')))
    expect(offenders).toEqual([])
  })
})
