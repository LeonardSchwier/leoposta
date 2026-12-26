import { defineConfig, devices } from '@playwright/test'
import { STATE_DIR, stackId, dataDir, autoconfigPort, keyLookupPort, calendarSubscribePort } from './tests/e2e-real/stateDir'

export const E2E_TOKEN = 'e2e-real-token'
const SID = stackId()
const PWA_PORT = 3201 + 10 * SID
const DESKTOP_PORT = 3202 + 10 * SID

function server(port: number, dist: string, data: string) {
  return {
    command: `rm -rf ${data} && mkdir -p ${data} && mkdir -m 700 -p ${data}/gnupg && node server/index.js`,
    env: {
      PORT: String(port),
      HOST: '127.0.0.1',
      LEOPOSTA_TOKEN: E2E_TOKEN,
      LEOPOSTA_DATA_DIR: data,
      LEOPOSTA_DIST_DIR: dist,
      ALLOWED_ORIGINS: `http://127.0.0.1:${port}`,
      LEOPOSTA_GOA: 'off',
      LEOPOSTA_KEYRING: 'off',
      LEOPOSTA_NEW_MAIL_INTERVAL_MS: '1000',
      LEOPOSTA_SNOOZE_INTERVAL_MS: '1000',
      LEOPOSTA_AUTOCONFIG_URL: `http://127.0.0.1:${autoconfigPort()}/v1.1/`,
      LEOPOSTA_KEY_LOOKUP_URL: `http://127.0.0.1:${keyLookupPort()}`,
      LEOPOSTA_CALENDAR_SUBSCRIBE_URL: `http://127.0.0.1:${calendarSubscribePort()}`,
      GNUPGHOME: `${process.cwd()}/${data}/gnupg`
    },
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    stdout: 'pipe' as const,
    stderr: 'pipe' as const
  }
}

export default defineConfig({
  testDir: './tests/e2e-real',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: `${STATE_DIR}/report` }]],
  outputDir: `${STATE_DIR}/results`,
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'pwa', testIgnore: '**/desktop-shell.spec.ts', use: { ...devices['Desktop Chrome'], baseURL: `http://127.0.0.1:${PWA_PORT}`, desktop: false } },
    { name: 'desktop', grepInvert: /@service-worker/, use: { ...devices['Desktop Chrome'], viewport: { width: 1180, height: 780 }, baseURL: `http://127.0.0.1:${DESKTOP_PORT}`, desktop: true } }
  ],
  webServer: [
    server(PWA_PORT, 'dist-e2e', dataDir('pwa')),
    server(DESKTOP_PORT, 'dist-e2e-desktop', dataDir('desktop'))
  ]
})
