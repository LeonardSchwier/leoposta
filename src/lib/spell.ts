import type { Preferences } from './preferences'
import { setSpellcheck } from './shell'

export function spellAttrs(p: Pick<Preferences, 'spellcheck' | 'spellLang'>): { spellcheck: boolean, lang: string | undefined } {
  if (!p.spellcheck) return { spellcheck: false, lang: undefined }
  return { spellcheck: true, lang: p.spellLang === 'auto' ? undefined : p.spellLang }
}

export function syncShellSpellcheck(
  prefs: { subscribe: (run: (p: Pick<Preferences, 'spellcheck' | 'spellLang'>) => void) => () => void },
  apply: (enabled: boolean, language: string) => Promise<void> = (e, l) => setSpellcheck(e, l),
): () => void {
  let last = ''
  return prefs.subscribe((p) => {
    const key = `${p.spellcheck}|${p.spellLang}`
    if (key === last) return
    last = key
    apply(p.spellcheck, p.spellLang).catch(() => { last = '' })
  })
}
