import { describe, it, expect } from 'vitest'
import { peopleOf } from '../lib/messagePeople'

describe('peopleOf', () => {
  it('lists the sender first with the display name, then each recipient once', () => {
    expect(peopleOf({ from: 'Erika Muster', fromAddress: 'erika@example.test', to: ['ben@example.test', 'ERIKA@example.test'], cc: ['anna@example.test'], bcc: ['ben@example.test'] })).toEqual([
      { role: 'From', email: 'erika@example.test', name: 'Erika Muster' },
      { role: 'To', email: 'ben@example.test', name: '' },
      { role: 'Cc', email: 'anna@example.test', name: '' },
    ])
  })

  it('leaves out a name that is only the address, and entries without an address', () => {
    expect(peopleOf({ from: 'erika@example.test', fromAddress: 'erika@example.test', to: ['', 'undisclosed-recipients'] })).toEqual([
      { role: 'From', email: 'erika@example.test', name: '' },
    ])
  })
})

it('skips missing addresses at group boundaries in JSON', () => {
  expect(peopleOf(JSON.parse('{"to":[null,"ben@example.test"],"cc":[null],"bcc":[42]}'))).toEqual([
    { role: 'To', email: 'ben@example.test', name: '' },
  ])
})
