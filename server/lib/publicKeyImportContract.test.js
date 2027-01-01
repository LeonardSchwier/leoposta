import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as openpgp from 'openpgp'
import { makeKey } from '../fixtures/pgpMail.js'

test('public key import fixtures keep the requested issue date and recipient', async () => {
  const example = JSON.parse(readFileSync(new URL('../../docs/contracts/public-key-import.json', import.meta.url)))
  const date = new Date('2024-01-15T12:00:00Z')
  const { publicKey } = await makeKey({ email: example.address, date })
  const key = await openpgp.readKey({ armoredKey: publicKey })
  assert.equal(key.getCreationTime().getTime(), date.getTime())
  assert.equal((await key.getPrimaryUser()).user.userID.email, example.address)
  await assert.rejects(openpgp.readKey({ armoredKey: example.rejectedText }))
})
