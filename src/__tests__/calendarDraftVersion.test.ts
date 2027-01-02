import { afterEach, expect, it } from 'vitest'
import { CalendarAPI } from '../api'
import { setFetch } from './helpers'

const original = globalThis.fetch
afterEach(() => { globalThis.fetch = original })

it('an explicitly empty calendar draft version survives DELETE without adding a version for older callers', async () => {
  const versions: (string | null)[] = []
  const bodies: (string | undefined)[] = []
  setFetch((url, init) => {
    versions.push(new URL(url, 'https://app.example.test').searchParams.get('etag'))
    bodies.push(typeof init?.body === 'string' ? init.body : undefined)
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ success: true }) })
  })
  const draftRevision = 'a'.repeat(64)
  for (const tag of [undefined, '', 'r1']) {
    await CalendarAPI.deleteEvent('/calendar/', 'draft', '/calendar/draft.ics', false, tag, draftRevision)
  }
  expect(versions).toEqual([null, '', 'r1'])
  expect(bodies).toEqual(Array(3).fill(JSON.stringify({ draftRevision })))
})
