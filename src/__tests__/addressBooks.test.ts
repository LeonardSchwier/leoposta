import { describe, it, expect } from 'vitest'
import { contactsFirst } from '../lib/addressBooks'

const b = (name: string) => ({ uri: `/dav/${name}/`, name })

describe('contactsFirst', () => {
  it('puts the address book called Contacts on top and keeps the others in their order', () => {
    expect(contactsFirst([b('Zeta'), b('Contacts'), b('Alpha')]).map((x) => x.name)).toEqual(['Contacts', 'Zeta', 'Alpha'])
    expect(contactsFirst([b('Alpha'), b('Beta'), b('Contacts')]).map((x) => x.name)).toEqual(['Contacts', 'Alpha', 'Beta'])
  })
  it('ignores case and surrounding spaces; only the whole name counts', () => {
    expect(contactsFirst([b('Work'), { uri: '/c/', name: '  contacts ' }]).map((x) => x.uri)).toEqual(['/c/', '/dav/Work/'])
    expect(contactsFirst([b('Work'), b('Contacts backup')]).map((x) => x.name)).toEqual(['Work', 'Contacts backup'])
  })
  it('without such a book, or with nothing, the list is as it was and is not modified', () => {
    const list = [b('B'), b('A')]
    expect(contactsFirst(list)).toEqual(list)
    expect(contactsFirst([])).toEqual([])
    const input = [b('Zeta'), b('Contacts')]
    contactsFirst(input)
    expect(input.map((x) => x.name)).toEqual(['Zeta', 'Contacts'])
  })
})
