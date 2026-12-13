import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { startPlatform } from '../lib/shell'

const css = readFileSync('src/styles/gnome.css', 'utf8')

describe('the shell text scale reaches the GNOME base font size', () => {
  it('multiplies the shell font size by the text scale, which is 1 when the shell sends none', () => {
    expect(css).toMatch(/--font-size-base:\s*calc\(var\(--ds-shell-font-size, 11pt\) \* var\(--ds-shell-text-scale, 1\)\);/)
  })

  it('writes the text scale from the payload next to the font size', () => {
    const win = window as Window & { __LEOPOSTA_SHELL__?: unknown }
    win.__LEOPOSTA_SHELL__ = {
      platform: 'linux', desktop: 'gnome', colorScheme: 'light', accentRgb: null, accentName: 'blue',
      contrast: 'normal', reducedMotion: false,
      font: { family: 'Cantarell', sizePt: 12, textScale: 1.5 },
      monospaceFont: { family: 'Adwaita Mono', sizePt: 11, textScale: 1 },
      buttonLayout: { start: [], end: [] },
      titlebarActions: { double: 'none', middle: 'none', right: 'none' },
      overlayScrolling: true, windowState: 'normal', windowControls: false, focused: true,
    }
    const stop = startPlatform(window, { matchMedia: () => ({ matches: false }) })
    const html = document.documentElement
    expect(html.style.getPropertyValue('--ds-shell-font-size')).toBe('12pt')
    expect(html.style.getPropertyValue('--ds-shell-text-scale')).toBe('1.5')
    stop()
    delete win.__LEOPOSTA_SHELL__
  })
})
