import { describe, it, expect } from 'vitest'
import { parseMailto } from '../lib/mailto'
import { linearTime } from './linearTime'

describe('parseMailto', () => {
  it('takes recipients, cc, bcc, subject and body, decoded', () => {
    expect(parseMailto('mailto:erika@example.test?subject=Hello%20World&body=Line%201%0ALine%202&cc=max@example.test&bcc=anna@example.test')).toEqual({
      to: ['erika@example.test'], cc: ['max@example.test'], bcc: ['anna@example.test'], subject: 'Hello World', body: 'Line 1\nLine 2'
    })
    expect(parseMailto('MAILTO:a@example.test,b@example.test')?.to).toEqual(['a@example.test', 'b@example.test'])
    expect(parseMailto('mailto:?to=a@example.test&subject=x')?.to).toEqual(['a@example.test'])
  })

  it('never takes a file, an attachment or any other parameter', () => {
    const m = parseMailto('mailto:erika@example.test?attach=/home/erika/.ssh/id_rsa&attachment=file:///etc/passwd&Attach=%2Fetc%2Fshadow&x-foo=1&subject=Hi')
    expect(m).toEqual({ to: ['erika@example.test'], cc: [], bcc: [], subject: 'Hi', body: '' })
    expect(JSON.stringify(m)).not.toMatch(/passwd|shadow|id_rsa/)
  })

  it('refuses anything that is not a single plain address', () => {
    expect(parseMailto('mailto:"x" <a@example.test>')?.to).toEqual([])
    expect(parseMailto('mailto:a@example.test%0D%0ABcc:evil@example.test')?.to).toEqual([])
    expect(parseMailto('mailto:a b@example.test;c@example.test')?.to).toEqual([])
    expect(parseMailto('mailto:a@example.test?subject=Hi%0D%0ABcc:evil@example.test')?.subject).toBe('Hi Bcc:evil@example.test')
    expect(parseMailto('mailto:%E0%A4%A@example.test')).toEqual({ to: [], cc: [], bcc: [], subject: '', body: '' })
  })

  it('is not a mailto link, or empty: nothing', () => {
    expect(parseMailto('https://example.test/')).toBeNull()
    expect(parseMailto('javascript:alert(1)')).toBeNull()
    expect(parseMailto('')).toBeNull()
  })

  it('limits the number of recipients and the length of subject and body', () => {
    const many = Array.from({ length: 80 }, (_, i) => `u${i}@example.test`).join(',')
    expect(parseMailto(`mailto:${many}`)?.to).toHaveLength(20)
    expect(parseMailto(`mailto:a@example.test?subject=${'x'.repeat(5000)}&body=${'y'.repeat(100000)}`)).toMatchObject({ subject: 'x'.repeat(998), body: 'y'.repeat(20000) })
  })

  it('takes linear time', () => {
    for (const unit of ['a,', '%', '&', '?', 'a@b.c,']) {
      const t = linearTime((n) => { const s = 'mailto:' + unit.repeat(n); return () => parseMailto(s) })
      expect(t.ok, `${JSON.stringify(unit)}: ${t.detail}`).toBe(true)
    }
  })
})
