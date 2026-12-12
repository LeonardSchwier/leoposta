import tseslint from 'typescript-eslint'
import svelte from 'eslint-plugin-svelte'
import factory from 'agentic-pdlc/eslint'

export default tseslint.config(
  {
    ignores: [
      'dist/', 'dist-*/', '.e2e-real/', '.e2e-data/', 'test-results/', 'playwright-report/',
      'src-tauri/', 'scripts/src-tauri/', '.worktrees/', 'public/'
    ]
  },
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    languageOptions: { parser: tseslint.parser }
  },
  ...svelte.configs['flat/base'],
  {
    files: ['**/*.svelte', '**/*.svelte.{js,ts}'],
    languageOptions: { parserOptions: { parser: tseslint.parser } }
  },
  { plugins: { '@typescript-eslint': tseslint.plugin } },
  ...factory({ timerModules: ['server/lib/timers.js', 'src/lib/debounce.ts'] })
)
