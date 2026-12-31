import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { relaySearch } from '../android/integration/refuse-search.mjs'

function relay(term) {
  const app = new EventEmitter()
  const answers = []
  const forwarded = []
  let closed = false
  app.write = value => { answers.push(value) }
  app.destroy = () => { closed = true }
  relaySearch(app, { write: value => { forwarded.push(value) } }, term)
  return { answers, forwarded, closed: () => closed, send: data => app.emit('data', Buffer.from(data, 'latin1')) }
}

test('the isolated refusal fixture leaves ordinary queries and other folders on Dovecot', () => {
  const { send, answers, forwarded } = relay('reject-keyboard-search')
  send('A1 EXAMINE "INBOX"\r\nA2 SEARCH TO "x@example.test"\r\nA3 SEARCH BODY "reject-')
  send('keyboard-search"\r\nA4 EXAMINE Archive\r\nA5 UID SEARCH BODY "reject-keyboard-search"\r\n')
  assert.deepEqual(answers, ['A3 NO Search unavailable in this folder\r\n'])
  assert.deepEqual(forwarded, [
    'A1 EXAMINE "INBOX"\r\n', 'A2 SEARCH TO "x@example.test"\r\n',
    'A4 EXAMINE Archive\r\n', 'A5 UID SEARCH BODY "reject-keyboard-search"\r\n'
  ])
})

test('the whole-inbox refusal fixture handles split frames and closes on unbounded input', () => {
  const { send, answers, forwarded, closed } = relay()
  send('A1 EXAMINE INBOX\r')
  send('\nA2 SEARCH 1:5 TO "x@example.test"\r\nA3 UID SEARCH ALL\r\n')
  assert.deepEqual(answers, ['A2 NO Search unavailable in this folder\r\n', 'A3 NO Search unavailable in this folder\r\n'])
  assert.deepEqual(forwarded, ['A1 EXAMINE INBOX\r\n'])
  assert.equal(closed(), false)
  send('f'.repeat(65_537))
  assert.equal(closed(), true)
})
