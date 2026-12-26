import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from './store.js'
import { checkStoreInWorker } from './check.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-check-'))

test('the check runs beside the server: it repairs the copy while the main thread keeps working', async () => {
  const dir = tmp()
  const s = openStore(dir)
  s.setFolder('INBOX', {})
  s.putMessages('INBOX', [{ uid: 1 }])
  s.saveBody('INBOX', 1, Buffer.from('abc'))
  fs.rmSync(s.message('INBOX', 1).raw_path)
  s.close()
  let turns = 0
  let running = true
  const count = () => { turns++; if (running) setImmediate(count) }
  setImmediate(count)
  await checkStoreInWorker(dir)
  running = false
  assert.ok(turns > 1)
  const after = openStore(dir)
  assert.deepEqual(after.missingBodies('INBOX', 5), [1])
  after.close()
})

test('a check that cannot open the copy is an error', async () => {
  const file = path.join(tmp(), 'not-a-folder')
  fs.writeFileSync(file, 'x')
  await assert.rejects(checkStoreInWorker(file))
})
