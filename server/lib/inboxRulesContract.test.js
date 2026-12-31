import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { matchRule, runRulesOnNewMail } from './rules.js'

const contract = JSON.parse(readFileSync(new URL('../../docs/contracts/inbox-rules.json', import.meta.url), 'utf8'))
const { rules, before, disabled, arrivals } = contract

test('shared inbox rules cover six literal operators and all five envelope fields', () => {
  assert.equal(contract.version, 1)
  const conditions = rules.flatMap(rule => rule.conditions)
  assert.deepEqual(new Set(conditions.map(c => c.field)), new Set(['from', 'to', 'cc', 'subject', 'folder']))
  const samples = {
    contains: ['[urgent]', 'absent'],
    not_contains: ['missing', '[urgent]'],
    equals: ['A [URGENT] update', 'update'],
    not_equals: ['update', 'A [URGENT] update'],
    starts_with: ['a [', 'update'],
    ends_with: ['UPDATE', 'a ['],
  }
  assert.deepEqual(new Set(conditions.map(c => c.operator)), new Set(Object.keys(samples)))
  for (const [operator, values] of Object.entries(samples)) {
    for (const [index, value] of values.entries()) {
      const rule = { conditions: [{ field: 'subject', operator, value }] }
      assert.equal(matchRule({ subject: 'A [URGENT] update' }, rule), index === 0, operator)
    }
  }
})

for (const message of arrivals) {
  test('first enabled inbox rule for ' + message.subject, () => {
    const matches = rules.filter(rule => rule.enabled && matchRule(message, rule))
    assert.equal(matches[0]?.id ?? null, message.expected)
    if (message.expected === 'move') {
      assert.deepEqual(matches.map(rule => rule.id), ['move', 'label'])
      assert.equal(matchRule(message, rules[0]), true)
      assert.equal(rules[0].enabled, false)
    }
  })
}

test('disabled refresh advances the inbox cursor and fresh headers run once in UID order', async () => {
  const key = 'reader@example.test'
  const cursors = {}
  const messages = []
  const actions = []
  const saves = []
  const append = message => {
    const addresses = list => list.map(address => ({ address }))
    messages.push({
      uid: messages.length + 1,
      envelope: {
        from: [{ name: message.from, address: message.fromAddress }],
        to: addresses(message.to), cc: addresses(message.cc), subject: message.subject,
      },
    })
  }
  const client = {
    capabilities: new Set(['MOVE']),
    mailbox: { path: 'INBOX', uidValidity: 91n, get exists() { return messages.length } },
    async *fetch(range, query, options) {
      assert.ok(!query.source)
      if (range === '*') {
        yield messages.at(-1)
        return
      }
      assert.deepEqual(options, { uid: true })
      assert.equal(query.envelope, true)
      assert.equal(range, (cursors[key].lastUid + 1) + ':*')
      const first = Math.min(Number(range.split(':')[0]), messages.at(-1).uid)
      for (const message of messages.slice().reverse()) if (message.uid >= first) yield message
    },
    async messageMove(uid, folder, options) {
      assert.deepEqual(options, { uid: true })
      actions.push({ uid, moved: folder })
      return { destination: folder }
    },
    async messageFlagsAdd(uid, flags, options) {
      assert.deepEqual(options, { uid: true })
      actions.push({ uid, flags })
      return true
    },
  }
  const run = configured => runRulesOnNewMail(client, { key, rules: configured, cursors, save: () => saves.push(cursors[key].lastUid) })
  append(before)
  assert.deepEqual(await run(rules), [])
  assert.deepEqual(cursors[key], { uidValidity: '91', lastUid: 1 })
  append(disabled)
  assert.deepEqual(await run(rules.map(rule => ({ ...rule, enabled: false }))), [])
  assert.deepEqual(cursors[key], { uidValidity: '91', lastUid: 2 })
  assert.deepEqual(saves, [1, 2])
  assert.deepEqual(actions, [])
  arrivals.forEach(append)
  const uidOf = id => arrivals.findIndex(message => message.expected === id) + 3
  const expected = [
    { uid: uidOf('move'), moved: 'Receipts' },
    { uid: uidOf('label'), label: 'Team_1' },
    { uid: uidOf('star'), flagged: true },
  ]
  assert.deepEqual(await run(rules), expected)
  assert.equal(cursors[key].lastUid, messages.length)
  assert.deepEqual(await run(rules), [])
  assert.deepEqual(actions, [
    expected[0], { uid: uidOf('label'), flags: ['Team_1'] }, { uid: uidOf('star'), flags: ['\\Flagged'] },
  ])
})
