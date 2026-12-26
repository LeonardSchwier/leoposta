import { describe, it, expect } from 'vitest'
import { exportCollection, exportFileName } from '../lib/davExport'

describe('exportFileName', () => {
  it('keeps the name readable and safe for a file', () => {
    expect(exportFileName('Work & Family', 'ics')).toBe('Work & Family.ics')
    expect(exportFileName('../a/b:c', 'vcf')).toBe('a b c.vcf')
    expect(exportFileName('...', 'vcf')).toBe('export.vcf')
  })
})

describe('exportCollection', () => {
  it('saves what the server sends and says where it went in the desktop app', async () => {
    let written = ''
    const note = await exportCollection(async () => new Response('BEGIN:VCARD'), 'a.vcf', async (blob, name) => {
      written = `${name}:${await blob.text()}`
      return { where: 'downloads', id: 1, name, folder: '/home/u/Downloads' }
    })
    expect(written).toBe('a.vcf:BEGIN:VCARD')
    expect(note).toContain('a.vcf')
  })

  it('reports the server error and saves nothing', async () => {
    let saved = false
    await expect(exportCollection(async () => new Response('{"error":"server unreachable"}', { status: 502 }), 'a.ics', async () => {
      saved = true
      return { where: 'browser' }
    })).rejects.toThrow('server unreachable')
    expect(saved).toBe(false)
  })
})
