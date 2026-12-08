import { beforeAll, describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf-8')

type WebServer = { command: string }
type Config = { outputDir: string, reporter: [string, { outputFolder?: string }?][], webServer: WebServer[] }
let config: Config
beforeAll(async () => {
  process.env.E2E_STACK_ID = '7'
  config = (await import(path.join(root, 'playwright.real.config.ts'))).default as Config
}, 60_000)

describe('real-stack runs with different E2E_STACK_ID never touch each other\'s files', () => {
  it('stack.sh keeps its state (smtp pid, log, layout) in .e2e-real/stack-<id> and only wipes that', () => {
    const sh = read('tests/stack/stack.sh')
    expect(sh).toMatch(/^STATE="\.e2e-real\/stack-\$SID"$/m)
    expect(sh).not.toMatch(/rm -rf "?\.e2e-real"?\s/)
  })

  it('the Playwright config puts data dirs, results and report under the same stack dir', () => {
    const dir = '.e2e-real/stack-7'
    expect(config.outputDir).toBe(`${dir}/results`)
    expect(config.reporter.find((r) => r[0] === 'html')?.[1]?.outputFolder).toBe(`${dir}/report`)
    const servers = config.webServer.filter((s) => s.command.includes('server/index.js'))
    expect(servers.length).toBe(2)
    expect(servers.map((s) => s.command.split(' && ')[0]).sort()).toEqual([`rm -rf ${dir}/data-desktop`, `rm -rf ${dir}/data-pwa`])
  })

  it('no spec, fixture or helper hard-codes a shared path under .e2e-real', () => {
    const dir = path.join(root, 'tests/e2e-real')
    for (const f of fs.readdirSync(dir).filter((n) => /\.ts$/.test(n) && n !== 'stateDir.ts')) {
      expect(read(`tests/e2e-real/${f}`), f).not.toMatch(/['"`]\.e2e-real\//)
    }
  })

  it('E2E_STACK_ID is a number; anything else falls back to stack 0 instead of reaching outside .e2e-real', async () => {
    const { stackDir } = await import(path.join(root, 'tests/e2e-real/stateDir.ts'))
    expect(stackDir('3')).toBe('.e2e-real/stack-3')
    expect(stackDir('')).toBe('.e2e-real/stack-0')
    expect(stackDir('../../x')).toBe('.e2e-real/stack-0')
  })
})
