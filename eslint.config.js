import tseslint from 'typescript-eslint'
import svelte from 'eslint-plugin-svelte'
import factory, { rules as factoryRules } from 'agentic-pdlc/eslint'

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
  ...factory({ timerModules: ['server/lib/timers.js', 'src/lib/debounce.ts'] }),
  {
    files: ['tests/e2e-real/**/*.ts', 'tests/e2e/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        ...factoryRules['no-restricted-syntax'],
        {
          selector: "CallExpression[callee.name='expect'] AwaitExpression > CallExpression[callee.property.name=/^(allTextContents|allInnerTexts|textContent|innerText|innerHTML|count|isVisible|isHidden|isChecked|isEnabled|isDisabled|inputValue|getAttribute)$/]",
          message: 'This reads the page once and flakes. Use a retrying assertion: await expect(locator).toHaveText/toHaveCount/toBeVisible, or await expect.poll(() => locator.method()).'
        }
      ]
    }
  }
)
