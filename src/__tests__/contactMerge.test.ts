import { describe, it, expect } from 'vitest'
import { findDuplicates, mergeCards, referencedByList, type MergeCard } from '../lib/contactMerge'

const card = (uid: string, name: string, emails: string[], extra: string[] = [], version = '3.0'): MergeCard => ({
  uid, name, emails,
  vcf: ['BEGIN:VCARD', `VERSION:${version}`, `UID:${uid}`, `FN:${name}`, ...emails.map((e) => `EMAIL:${e}`), ...extra, 'END:VCARD', ''].join('\r\n')
})

describe('finding duplicates', () => {
  it('joins by address and by name, and says which', () => {
    const groups = findDuplicates([
      card('1', 'Erika Muster', ['erika@example.test']),
      card('2', 'E. M.', ['ERIKA@example.test']),
      card('3', 'Max Beispiel', ['max@example.test']),
      card('4', 'Beispiel, Max', ['other@example.test']),
      card('5', 'Single', ['single@example.test'])
    ])
    expect(groups.map((g) => [g.cards.map((c) => c.uid), g.sameAddress])).toEqual([[['1', '2'], true], [['3', '4'], false]])
  })

  it('leaves distribution lists alone', () => {
    expect(findDuplicates([card('1', 'Team', [], ['KIND:group']), card('2', 'Team', [])])).toEqual([])
  })
})

describe('merging', () => {
  it('keeps every address, number and note and puts other names into the notes', () => {
    const merged = mergeCards([
      card('1', 'Erika Muster', ['erika@example.test'], ['TEL:+49 30 1234', 'ORG:Alpha', 'NOTE:first']),
      card('2', 'Erika M.', ['ERIKA@example.test', 'work@example.test'], ['TEL:+49301234', 'TEL:555', 'ORG:Beta', 'NOTE:second', 'item1.URL:https://example.test', 'item1.X-ABLabel:Blog'])
    ])
    const vcf = merged.vcf.replace(/\r\n[ \t]/g, '')
    expect(merged.keep.uid).toBe('2')
    expect(merged.remove.map((c) => c.uid)).toEqual(['1'])
    expect(vcf.match(/^EMAIL/gm)).toHaveLength(2)
    expect(vcf.match(/^TEL/gm)).toHaveLength(2)
    expect(vcf).toContain('item1.URL:https://example.test')
    expect(vcf).toContain('item1.X-ABLabel:Blog')
    for (const text of ['first', 'second', 'Name: Erika Muster', 'Organization: Alpha']) expect(vcf).toContain(text)
  })

  it('renames a label group so it does not collide, and says when a photo cannot be kept', () => {
    const merged = mergeCards([
      card('1', 'A', ['a@example.test'], ['item1.URL:https://one.example', 'item1.X-ABLabel:One', 'PHOTO;VALUE=uri:https://example.test/1.jpg']),
      card('2', 'A', ['a@example.test'], ['item1.URL:https://two.example', 'item1.X-ABLabel:Two', 'PHOTO;VALUE=uri:https://example.test/2.jpg'])
    ])
    expect(merged.vcf).toContain('item1.X-ABLabel:One')
    expect(merged.vcf).toMatch(/merged\d+\.X-ABLabel:Two/)
    expect(merged.lost).toEqual(['photo'])
  })
})

describe('not losing data', () => {
  it('keeps grouped entries that only have extension properties', () => {
    const merged = mergeCards([
      card('1', 'A', ['a@example.test'], ['TEL:1', 'TEL:2']),
      card('2', 'A', ['a@example.test'], ['item1.X-ABDATE:2001-02-03', 'item1.X-ABLabel:Met'])
    ])
    expect(merged.vcf).toMatch(/merged1\.X-ABDATE:2001-02-03/)
    expect(merged.vcf).toMatch(/merged1\.X-ABLabel:Met/)
  })

  it('refuses old formats, mixed versions and unreadable lines', () => {
    const plain = card('1', 'A', ['a@example.test'])
    expect(mergeCards([plain, card('2', 'A', [], ['NOTE;ENCODING=QUOTED-PRINTABLE:a=', 'b'])]).blocked).not.toBe('')
    expect(mergeCards([plain, card('2', 'A', [], [], '2.1')]).blocked).not.toBe('')
    expect(mergeCards([plain, card('2', 'A', [], [], '4.0')]).blocked).toContain('versions')
    expect(mergeCards([plain, card('2', 'A', [], ['NOTE:see END:VCARD'])]).blocked).not.toBe('')
    expect(mergeCards([plain, card('2', 'A', [])]).blocked).toBe('')
  })

  it('keeps differing name parts in the notes and letters in phone entries', () => {
    const merged = mergeCards([
      card('1', 'Erika Muster', [], ['N:Muster;Erika;;;', 'TEL:see website', 'TEL:1']),
      card('2', 'Erika Muster', [], ['N:Muster;Erika;Maria;Dr.;', 'TEL:ask at desk'])
    ])
    expect(merged.vcf.replace(/\r\n[ \t]/g, '')).toContain('Name parts: Muster\\, Erika\\, Maria\\, Dr.')
    expect(merged.vcf.match(/^TEL/gm)).toHaveLength(3)
  })

  it('does not tick people who only share a family address, or two address pairs bridged by a name', () => {
    expect(findDuplicates([card('1', 'Erika Muster', ['family@example.test']), card('2', 'Max Muster', ['family@example.test'])])[0].sameAddress).toBe(false)
    const bridged = findDuplicates([card('1', 'Al', ['x@example.test']), card('2', 'Bo', ['x@example.test']), card('3', 'Bo', ['y@example.test']), card('4', 'Cy', ['y@example.test'])])
    expect(bridged.map((g) => g.sameAddress)).toEqual([false])
  })

  it('knows when a distribution list refers to a card', () => {
    const list = card('9', 'Team', [], ['KIND:group', 'MEMBER:urn:uuid:abc-1'])
    expect(referencedByList([list], ['abc-1'])).toBe(true)
    expect(referencedByList([list], ['other'])).toBe(false)
  })
})

it('keeps distinct parameters on ordinary and grouped values', () => {
  const merged = mergeCards(['HOME', 'WORK'].map((type) => card(type, 'A', [], [
    'TEL;TYPE=' + type + ':123', 'item1.EMAIL;TYPE=' + type + ':a@example.test', 'item1.X-ABLabel:Same'
  ])))
  for (const type of ['HOME', 'WORK']) {
    expect(merged.vcf).toContain('TEL;TYPE=' + type + ':123')
    expect(merged.vcf).toContain('EMAIL;TYPE=' + type + ':a@example.test')
  }
})

it('unfolds group properties for both detection and member protection', () => {
  const list = card('list', 'A', [], ['item1.KIND;VALUE=text:gr\r\n oup', 'MEMBER:urn:uuid:two'])
  expect(findDuplicates([list, card('one', 'A', [])])).toEqual([])
  expect(referencedByList([list], ['two'])).toBe(true)
})
