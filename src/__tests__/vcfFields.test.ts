import { describe, it, expect } from 'vitest'
import { contactToVCFObj, cardExtras } from '../lib/vcf'

const base = ['BEGIN:VCARD', 'VERSION:3.0', 'UID:u', 'FN:Erika', 'EMAIL;TYPE=HOME:a@example.test', 'item1.EMAIL;TYPE=WORK:b@example.test', 'item1.X-ABLabel:Office', 'TEL;TYPE=HOME:111', 'BDAY:--0506', 'PHOTO;VALUE=uri:https://example.test/p.jpg', 'END:VCARD', ''].join('\r\n')
const rows = (...v: string[]) => v.map((value) => ({ value, was: value }))

describe('several values, birthday and photo', () => {
  it('leaves everything as it was when nothing changed', () => {
    const out = contactToVCFObj({ name: 'Erika', uid: 'u', emails: rows('a@example.test', 'b@example.test'), phones: rows('111') }, base)
    for (const line of base.split('\r\n').filter((l) => l && !/^(BEGIN|END|VERSION|UID|FN)/.test(l))) expect(out).toContain(line)
  })

  it('changes, removes and adds rows and keeps their types', () => {
    const out = contactToVCFObj({ name: 'Erika', uid: 'u', emails: [{ value: 'new@example.test', was: 'a@example.test' }, { value: 'c@example.test' }], phones: [{ value: '111', was: '111' }, { value: '222' }] }, base)
    expect(out).toContain('EMAIL;TYPE=HOME:new@example.test')
    expect(out).toContain('EMAIL;TYPE=INTERNET:c@example.test')
    expect(out).not.toContain('b@example.test')
    expect(out).not.toContain('X-ABLabel')
    expect(out).toContain('TEL;TYPE=CELL:222')
  })

  it('sets and removes birthday and photo in the format of the card', () => {
    const data = 'data:image/jpeg;base64,QUJD'
    const v3 = contactToVCFObj({ name: 'E', uid: 'u', birthday: '2001-05-06', photo: data }, base)
    expect(v3).toContain('BDAY:2001-05-06')
    expect(v3).toContain('PHOTO;ENCODING=b;TYPE=JPEG:QUJD')
    expect(cardExtras(v3)).toEqual({ birthday: '2001-05-06', photo: data })
    const v4 = contactToVCFObj({ name: 'E', uid: 'u', birthday: '2001-05-06', photo: data }, base.replace('VERSION:3.0', 'VERSION:4.0'))
    expect(v4).toContain('BDAY:20010506')
    expect(v4.replace(/\r\n[ \t]/g, '')).toContain('PHOTO:data:image/jpeg\\;base64\\,QUJD')
    expect(cardExtras(v4).photo).toBe(data)
    expect(contactToVCFObj({ name: 'E', uid: 'u' }, v4)).toBe(v4)
    const none = contactToVCFObj({ name: 'E', uid: 'u', birthday: '', photo: null }, v3)
    expect(cardExtras(none)).toEqual({ birthday: '', photo: '' })
  })

  it('never shows a picture from the network', () => {
    expect(cardExtras(base).photo).toBe('')
  })
})

describe('two equal addresses', () => {
  it('removes the row that was removed, not the first that reads the same', () => {
    const two = ['BEGIN:VCARD', 'VERSION:3.0', 'UID:u', 'FN:E', 'EMAIL;TYPE=HOME:a@example.test', 'item1.EMAIL;TYPE=WORK:a@example.test', 'item1.X-ABLabel:Office', 'END:VCARD', ''].join('\r\n')
    const out = contactToVCFObj({ name: 'E', uid: 'u', emails: [{ value: 'a@example.test', was: 'a@example.test', at: 1 }] }, two)
    expect(out).not.toContain('TYPE=HOME')
    expect(out).toContain('X-ABLabel:Office')
  })
})
