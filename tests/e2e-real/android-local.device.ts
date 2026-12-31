import { test, expect } from '@playwright/test'
import { deviceStorageTests } from '../../scripts/android-parity-local.js'
import { verifyDeviceStorage } from './android-device'

test('Android checks protected drafts, offline mail and persisted delivery jobs on the device', async () => {
  expect(await verifyDeviceStorage()).toBeGreaterThanOrEqual(deviceStorageTests.length)
})
