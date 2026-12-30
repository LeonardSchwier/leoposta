import { describe, expect, it } from 'vitest'
import contract from '../../docs/contracts/contact-fields.json'
import { cardExtras, contactToVCFObj } from '../lib/vcf'

const { name, first, second, phone, otherPhone, birthday, photo } = contract

function properties(card: string) {
  for (const line of card.split('\r\n')) {
    expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75)
  }
  return card.replace(/\r\n[ \t]/g, '').split('\r\n').sort()
}

describe.each(contract.cases)('Linux vCard $version', ({ version, uid, base, kept, added }) => {
  const header = ['BEGIN:VCARD', `VERSION:${version}`, `UID:${uid}`, `FN:${name}`, 'N:Muster;Erika;;;']
  const footer = ['END:VCARD', '']
  const fields = { uid, name, birthday, photo }

  it('creates both addresses and numbers, birthday and inline photo', () => {
    // Linux defaults to v3. A version-only template selects v4.
    const template = version === '4.0' ? 'BEGIN:VCARD\r\nVERSION:4.0\r\nEND:VCARD\r\n' : undefined
    const card = contactToVCFObj({
      ...fields,
      emails: [{ value: first }, { value: second }],
      phones: [{ value: phone }, { value: otherPhone }],
    }, template)
    const initial = version === '4.0'
      ? [`EMAIL:${first}`, `TEL;TYPE=cell:${phone}`]
      : [`EMAIL;TYPE=INTERNET:${first}`, `TEL;TYPE=CELL:${phone}`]
    expect(properties(card)).toEqual([...header, ...initial, ...added, ...footer].sort())
    expect(cardExtras(card)).toEqual({ birthday, photo })
  })

  it('extends the original card, edits a note and removes only the first address, its label and the photo', () => {
    const card = contactToVCFObj({
      ...fields,
      emails: [{ value: first, was: first, at: 0 }, { value: second }],
      phones: [{ value: phone, was: phone, at: 0 }, { value: otherPhone }],
      notes: 'Original',
    }, base)
    expect(properties(card)).toEqual([...header, ...kept, ...added, 'NOTE:Original', ...footer].sort())
    expect(cardExtras(card)).toEqual({ birthday, photo })

    const edit = {
      uid, name, notes: 'Updated',
      emails: [{ value: first, was: first, at: 0 }, { value: second, was: second, at: 1 }],
      phones: [{ value: phone, was: phone, at: 0 }, { value: otherPhone, was: otherPhone, at: 1 }],
    }
    const updated = contactToVCFObj(edit, card)
    expect(properties(updated)).toEqual([...header, ...kept, ...added, 'NOTE:Updated', ...footer].sort())
    expect(cardExtras(updated)).toEqual({ birthday, photo })

    const removed = contactToVCFObj({ ...edit, emails: edit.emails.slice(1), photo: null }, updated)
    const remaining = [...kept, ...added].filter(line => !line.startsWith('item1.') && !line.startsWith('PHOTO'))
    expect(properties(removed)).toEqual([...header, ...remaining, 'NOTE:Updated', ...footer].sort())
    expect(cardExtras(removed)).toEqual({ birthday, photo: '' })
  })

  it('uses the displayed phone while retaining unchanged server escapes and writing URI delimiters', () => {
    const raw = 'item1.TEL;VALUE=uri:tel:+49123\\;ext=42'
    const original = base.replace('TEL;TYPE=HOME:111', raw)
    const edit = (value: string) => contactToVCFObj({ uid, name,
      phones: [{ was: '+49123;ext=42', value, at: 0 }] }, original)
    expect(edit('+49123;ext=42')).toContain(raw)
    expect(edit('+49456;ext=42')).toContain('item1.TEL;VALUE=uri:tel:+49456;ext=42')
    expect(contactToVCFObj({ uid, name, phone: '+49123;ext=42' }, original)).toContain(raw)
    const text = 'TEL;VALUE=text:123\\,456'
    const plain = base.replace('TEL;TYPE=HOME:111', text)
    const change = (value: string) => contactToVCFObj({ uid, name,
      phones: [{ was: '123,456', value, at: 0 }] }, plain)
    expect(change('123,456')).toContain(text)
    expect(change('234,567')).toContain('TEL;VALUE=text:234\\,567')
    expect(contactToVCFObj({ uid, name, phone: '234;567' }, plain)).toContain('TEL;VALUE=text:234\\;567')
    expect(contactToVCFObj({ uid, name, phones: [{ value: '234,567' }] })).toContain(':234\\,567')
  })

  it('keeps label owners in the same group when removing addresses and photos', () => {
    const shared = [
      'item1.EMAIL:old@example.test', 'item1.TEL;VALUE=uri:tel:+49123;ext=42', 'item1.X-ABLabel:Shared',
      'item2.EMAIL:other@example.test', 'item2.X-ABDATE:2001-02-03', 'item2.X-ABLabel:Anniversary',
      'item3.EMAIL:last@example.test', 'ITEM3.x-ablabel:Old', 'item3.X-ABCustom:Keep',
      'item4.PHOTO:https://example.test/one.jpg', 'item4.X-ABLabel:Image', 'item4.X-ABADR:us'
    ]
    const value = 'BEGIN:VCARD\r\nVERSION:' + version + '\r\nUID:u\r\nFN:Erika\r\n' + shared.join('\r\n') + '\r\nEND:VCARD\r\n'
    const edited = contactToVCFObj({ uid: 'u', name: 'Erika', emails: [], photo: null,
      phones: [{ was: '+49123;ext=42', value: '+49456;ext=42', at: 0 }] }, value)
    for (const line of ['item1.TEL;VALUE=uri:tel:+49456;ext=42', 'item1.X-ABLabel:Shared',
      'item2.X-ABDATE:2001-02-03', 'item2.X-ABLabel:Anniversary', 'item3.X-ABCustom:Keep']) {
      expect(edited).toContain(line)
    }
    expect(edited).not.toContain('EMAIL:')
    expect(edited).not.toContain('x-ablabel:Old')
    expect(edited).not.toContain('item4.')
    const single = contactToVCFObj({ uid: 'u', name: 'Erika', email: '', phone: '' }, value)
    expect(single).not.toContain('item1.')
    expect(single).toContain('item2.X-ABDATE:2001-02-03')
  })

  it('keeps the other group and label when two addresses are equal', () => {
    const group = [`item2.EMAIL;TYPE=WORK:${first}`, 'item2.X-ABLabel:Work']
    const grouped = base.replace('END:VCARD', [...group, 'END:VCARD'].join('\r\n'))
    const card = contactToVCFObj({
      uid, name, emails: [{ value: first, was: first, at: 1 }], phones: [{ value: phone, was: phone }],
    }, grouped)
    expect(properties(card)).toEqual([...header, ...kept.filter(line => !line.startsWith('item1.')), ...group, ...footer].sort())
  })
})
