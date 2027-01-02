import { defineConfig } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { androidTiming } from './scripts/android-parity-timing.js'

const timing = androidTiming(process.env)
const outputFile = process.env.ANDROID_DEVICE_REPORT

function revision() {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim()
  if (git('status', '--porcelain')) throw Error('A device report requires a clean checkout')
  return git('rev-parse', 'HEAD')
}

export default defineConfig({
  testDir: './tests/e2e-real',
  testMatch: ['**/android-*.device.ts'],
  projects: [{ name: 'android-device' }],
  workers: 1,
  retries: 0,
  timeout: timing.timeout(1_200_000),
  outputDir: '.e2e-real/android-credential',
  metadata: outputFile ? { revision: revision(), emulatorTiming: timing.mode } : {},
  reporter: outputFile ? [['list'], ['json', { outputFile }]] : 'list'
})
