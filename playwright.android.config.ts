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
  testMatch: [
    '**/android-addresses.device.ts',
    '**/android-agenda.device.ts',
    '**/android-alerts.device.ts',
    '**/android-contact-fields.device.ts',
    '**/android-order.device.ts',
    '**/android-copies.device.ts',
    '**/android-collections.device.ts',
    '**/android-credential.device.ts', '**/android-dav.device.ts',
    '**/android-documents.device.ts',
    '**/android-invite.device.ts',
    '**/android-keyboard.device.ts',
    '**/android-offline.device.ts',
    '**/android-rules.device.ts',
    '**/android-status.device.ts',
    '**/android-signers.device.ts',
    '**/android-tasks.device.ts',
    '**/android-inboxes.device.ts', '**/android-local.device.ts', '**/android-recovery.device.ts'
  ],
  projects: [{ name: 'android-device' }],
  workers: 1,
  retries: 0,
  timeout: timing.timeout(1_200_000),
  outputDir: '.e2e-real/android-credential',
  metadata: outputFile ? { revision: revision(), emulatorTiming: timing.mode } : {},
  reporter: outputFile ? [['list'], ['json', { outputFile }]] : 'list'
})
