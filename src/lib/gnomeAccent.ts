import { themes, type Theme } from '@leonardschwier/leoforma/tokens'

const ROOT = ':root[data-platform="gnome"]'
const MODES = [['light', ''], ['dark', '[data-theme="dark"]']] as const

export function gnomeAccentCss(theme: Theme): string {
  return MODES.flatMap(([mode, scheme]) => {
    const named = Object.entries(theme.accents ?? {}).map(([name, modes]) => [`[data-accent="${name}"]`, modes[mode]] as const)
    return [['', theme.color[mode]] as const, ...named].map(([accent, roles]) =>
      `${ROOT}${scheme}${accent} { --accent-bg-color: ${roles.accentBg}; --accent-color: ${roles.accentStandalone}; }`)
  }).join('\n')
}

export function installGnomeAccents(doc: Document): void {
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(gnomeAccentCss(themes.adwaita))
  doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet]
}
