import { expect } from '@playwright/test'

export function observeDav() {
  const writes: { method: string, path: string, conditional: boolean, create: boolean }[] = []
  const revisions = new WeakMap<typeof writes[number], string>()
  let invalid = false
  return {
    output() {},
    watch(app: import('node:net').Socket) {
      let request = true
      let line = ''
      let skip = 0
      let length = 0
      let conditional = false
      let create = false
      let write: typeof writes[number] | undefined
      let ignored = false
      app.on('data', (chunk: Buffer) => {
        for (let i = 0; i < chunk.length && !invalid; i++) {
          if (skip > 0) {
            const count = Math.min(skip, chunk.length - i)
            skip -= count
            i += count - 1
            continue
          }
          if (chunk[i] === 13) continue
          if (chunk[i] !== 10) {
            if (ignored) continue
            if (chunk[i] === 58 && !request && !/^(?:content-length|if-match|if-none-match|transfer-encoding)$/i.test(line)) {
              ignored = true
              continue
            }
            if (line.length >= 2048) invalid = true
            else line += String.fromCharCode(chunk[i])
            continue
          }
          if (request) {
            const parts = /^([A-Z]+) (\/\S*) HTTP\/1\.[01]$/.exec(line)
            if (!parts) {
              invalid = true
              return
            }
            if (!['GET', 'HEAD', 'OPTIONS', 'PROPFIND', 'REPORT'].includes(parts[1])) {
              write = { method: parts[1], path: parts[2], conditional: false, create: false }
              writes.push(write)
            }
            request = false
          } else if (!line && !ignored) {
            if (write) {
              write.conditional = conditional
              write.create = create
            }
            write = undefined
            skip = length
            request = true
            conditional = false
            create = false
            length = 0
          } else if (/^content-length:/i.test(line)) {
            length = Number(line.slice(line.indexOf(':') + 1))
            if (!Number.isSafeInteger(length) || length < 0) invalid = true
          } else if (/^transfer-encoding:/i.test(line)) {
            invalid = true
          } else if (/^if-none-match:/i.test(line)) {
            create = /^if-none-match:\s*\*\s*$/i.test(line)
          } else if (/^if-match:/i.test(line)) {
            conditional = /^if-match:\s*"[^"]+"\s*$/i.test(line)
            if (write) {
              if (revisions.has(write)) invalid = true
              revisions.set(write, line.slice(line.indexOf(':') + 1).trim())
            }
          }
          line = ''
          ignored = false
        }
      })
    },
    lifecycle(collection: string) {
      expect(invalid).toBe(false)
      expect(writes).toHaveLength(2)
      const path = writes[0].path
      expect(path.startsWith(collection)).toBe(true)
      expect(path.slice(collection.length)).toMatch(/^leoposta-[A-Za-z0-9_-]{43}\.ics$/)
      expect(writes).toEqual([
        { method: 'PUT', path, conditional: false, create: true },
        { method: 'DELETE', path, conditional: true, create: false }
      ])
    },
    series(steps: { method: 'PUT' | 'DELETE', path: string, etag: string }[]) {
      expect(invalid).toBe(false)
      expect(writes.length).toBe(steps.length)
      for (const [index, target] of steps.entries()) {
        const observed = writes[index]
        expect(observed.method).toBe(target.method)
        expect(observed.path === target.path).toBe(true)
        expect(observed.conditional && !observed.create).toBe(true)
        expect(revisions.get(observed) === target.etag).toBe(true)
      }
    },
    sequence(paths: { path: string, create: boolean }[]) {
      expect(invalid).toBe(false)
      expect(writes).toEqual(paths.map(({ path, create }) => ({ method: 'PUT', path, conditional: !create, create })))
    },
    verify(path?: string) {
      expect(invalid).toBe(false)
      expect(writes).toEqual(path ? [{ method: 'PUT', path, conditional: true, create: false }] : [])
    },
  }
}
