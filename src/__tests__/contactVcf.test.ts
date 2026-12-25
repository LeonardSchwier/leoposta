import { describe, it, expect } from 'vitest'
import { contactToVCFObj } from '../lib/vcf'

const unfold = (s: string) => s.replace(/\r\n[ \t]/g, '')

describe('contactToVCFObj', () => {
  it('escapes TEXT values so a multi-line note or comma cannot break the card', () => {
    const v = unfold(contactToVCFObj({ uid: 'u1', name: 'Doe, Jane', notes: 'line 1\nline 2; more' }))
    expect(v).toContain('FN:Doe\\, Jane\r\n')
    expect(v).toContain('NOTE:line 1\\nline 2\\; more\r\n')
    expect(v.split('\r\n').filter(l => l.startsWith('line 2'))).toEqual([])
  })
  it('writes the required N property and the street in the street slot of ADR', () => {
    const v = contactToVCFObj({ uid: 'u1', name: 'Jane Q Doe', addressComponents: { street: 'Hauptstr. 1', locality: 'Köln', postalCode: '50667' } })
    expect(v).toContain('N:Doe;Jane Q;;;\r\n')
    expect(v).toContain('ADR;TYPE=HOME:;;Hauptstr. 1;Köln;;50667;\r\n')
  })
  it('folds long unicode lines at 75 octets without splitting a character', () => {
    const v = contactToVCFObj({ uid: 'u1', name: 'Ü'.repeat(60) + '😀'.repeat(10) })
    for (const l of v.split('\r\n')) expect(new TextEncoder().encode(l).length).toBeLessThanOrEqual(75)
    expect(unfold(v)).toContain('FN:' + 'Ü'.repeat(60) + '😀'.repeat(10) + '\r\n')
    expect(v).not.toContain('�')
  })
  it('editing keeps properties the editor does not show (second e-mail, BDAY, PHOTO, version)', () => {
    const base = ['BEGIN:VCARD', 'VERSION:4.0', 'UID:abc', 'FN:Old', 'EMAIL:first@x.test', 'EMAIL:second@x.test',
      'TEL:tel:+1', 'BDAY:19900101', 'PHOTO:data:image/png;base64,AAAA', 'NOTE:old', 'END:VCARD'].join('\r\n')
    const v = unfold(contactToVCFObj({ uid: 'abc', name: 'New Name', email: 'changed@x.test' }, base))
    expect(v).toContain('VERSION:4.0\r\n')
    expect(v).toContain('EMAIL:changed@x.test\r\n')
    expect(v).toContain('EMAIL:second@x.test\r\n')
    expect(v).not.toContain('first@x.test')
    expect(v).not.toContain('tel:+1')
    expect(v).toContain('BDAY:19900101')
    expect(v).toContain('PHOTO:data:image/png;base64,AAAA')
    expect(v).not.toContain('NOTE:old')
    expect(v.match(/^UID:/gm)).toHaveLength(1)
    expect(v.match(/^FN:/gm)).toHaveLength(1)
  })
  it('a new contact without uid gets a unique one (no collision between two "John"s)', () => {
    const a = /UID:(.*)\r\n/.exec(contactToVCFObj({ name: 'John' }))![1]
    const b = /UID:(.*)\r\n/.exec(contactToVCFObj({ name: 'John' }))![1]
    expect(a).not.toBe(b)
  })

  const stored = ['BEGIN:VCARD', 'VERSION:3.0', 'UID:k', 'FN:Dr. Erika Maria Muster', 'N:Muster;Erika;Maria;Dr.;',
    'item1.EMAIL;TYPE=WORK:erika@example.test', 'item1.X-ABLabel:Office', 'TEL;TYPE=WORK:+49 30 1', 'ORG:ACME;Sales',
    'NOTE;LANGUAGE=de:Hallo\\, Welt', 'URL;TYPE=WORK:https://example.test', 'URL:https://two.example.test',
    'ADR;TYPE=WORK:PO 1;Floor 2;Main 3;Town;NRW;12345;DE', 'END:VCARD'].join('\r\n')
  const asShown = {
    uid: 'k', name: 'Dr. Erika Maria Muster', email: 'erika@example.test', phone: '+49 30 1', org: 'ACME', notes: 'Hallo, Welt',
    website: 'https://example.test', addressComponents: { street: 'Main 3 Floor 2', locality: 'Town', region: 'NRW', postalCode: '12345', country: 'DE' }
  }
  const body = (v: string) => unfold(v).split('\r\n').filter(Boolean).filter((l) => !/^(BEGIN|END|VERSION|UID)/.test(l))

  it('saving without a change keeps every property as stored', () => {
    expect(body(contactToVCFObj(asShown, stored))).toEqual(body(stored))
  })
  it('changing one field rewrites only that value and keeps its type and the rest of the card', () => {
    const changed = (patch: object) => {
      const now = body(contactToVCFObj({ ...asShown, ...patch }, stored))
      return now.filter((l) => !body(stored).includes(l))
    }
    expect(changed({ phone: '+49 30 2' })).toEqual(['TEL;TYPE=WORK:+49 30 2'])
    expect(changed({ email: 'new@example.test' })).toEqual(['item1.EMAIL;TYPE=WORK:new@example.test'])
    expect(changed({ org: 'Globex' })).toEqual(['ORG:Globex;Sales'])
    expect(changed({ notes: 'Neu' })).toEqual(['NOTE;LANGUAGE=de:Neu'])
    expect(changed({ website: 'https://new.example.test' })).toEqual(['URL;TYPE=WORK:https://new.example.test'])
    expect(changed({ addressComponents: { ...asShown.addressComponents, locality: 'City' } })).toEqual(['ADR;TYPE=WORK:PO 1;Floor 2;Main 3;City;NRW;12345;DE'])
    expect(changed({ name: 'Dr. Erika Mustermann' })).toEqual(['FN:Dr. Erika Mustermann', 'N:Mustermann;Erika;;Dr.;'])
  })
  it('a cleared field is removed, its siblings stay', () => {
    const now = body(contactToVCFObj({ ...asShown, website: '', phone: '' }, stored))
    expect(body(stored).filter((l) => !now.includes(l))).toEqual(['TEL;TYPE=WORK:+49 30 1', 'URL;TYPE=WORK:https://example.test'])
  })
  it('keeps the tel: URI form of a vCard 4 number', () => {
    const v4 = ['BEGIN:VCARD', 'VERSION:4.0', 'UID:q', 'FN:A', 'TEL;VALUE=uri;TYPE="voice,work":tel:+1', 'END:VCARD'].join('\r\n')
    expect(unfold(contactToVCFObj({ uid: 'q', name: 'A', phone: '+2' }, v4))).toContain('TEL;VALUE=uri;TYPE="voice,work":tel:+2\r\n')
  })
})
