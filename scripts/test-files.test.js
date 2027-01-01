import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('changed drag-frame tests run the WebKit smoke once and propagate its result', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'leoposta-test-files-'))
  try {
    const dir = join(workspace, 'tests', 'desktop')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'run-desktop-smoke.sh'), 'echo webkit\nexit "$SMOKE_RESULT"\n')
    const drag = 'tests/desktop/test-drag-frame.py'
    const group = [drag, 'tests/desktop/webkit-smoke.py', 'tests/desktop/run-desktop-smoke.sh']
    for (const [status, files] of [[0, [drag]], [0, group], [13, group]]) {
      const result = spawnSync('bash', ['scripts/test-files.sh', ...files], {
        env: { ...process.env, GITHUB_WORKSPACE: workspace, SMOKE_RESULT: String(status) },
        encoding: 'utf8',
      })
      assert.ifError(result.error)
      assert.equal(result.status, status, result.stderr)
      assert.equal(result.stdout, 'webkit\n')
    }
  } finally {
    rmSync(workspace, { recursive: true, force: true })
  }
})
