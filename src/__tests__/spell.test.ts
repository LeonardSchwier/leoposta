import { describe, it, expect } from 'vitest'
import { spellAttrs, syncShellSpellcheck } from '../lib/spell'
import { writable } from 'svelte/store'

describe('spellAttrs', () => {
  it('off: spellcheck="false" and no language', () => {
    expect(spellAttrs({ spellcheck: false, spellLang: 'de' })).toEqual({ spellcheck: false, lang: undefined })
  })
  it('on with a language pins it; auto leaves the choice to the system', () => {
    expect(spellAttrs({ spellcheck: true, spellLang: 'de' })).toEqual({ spellcheck: true, lang: 'de' })
    expect(spellAttrs({ spellcheck: true, spellLang: 'en' })).toEqual({ spellcheck: true, lang: 'en' })
    expect(spellAttrs({ spellcheck: true, spellLang: 'auto' })).toEqual({ spellcheck: true, lang: undefined })
  })
})

describe('syncShellSpellcheck', () => {
  it('tells the shell once per change, and again after a failure', async () => {
    const store = writable({ spellcheck: true, spellLang: 'auto' as 'auto' | 'de' | 'en' })
    const calls: string[] = []
    let fail = false
    const stop = syncShellSpellcheck(store, async (e, l) => { calls.push(`${e}:${l}`); if (fail) throw new Error('x') })
    store.set({ spellcheck: true, spellLang: 'auto' })
    store.set({ spellcheck: true, spellLang: 'de' })
    store.set({ spellcheck: false, spellLang: 'de' })
    fail = true
    store.set({ spellcheck: true, spellLang: 'en' })
    await Promise.resolve()
    fail = false
    store.set({ spellcheck: true, spellLang: 'en' })
    stop()
    store.set({ spellcheck: false, spellLang: 'en' })
    expect(calls).toEqual(['true:auto', 'true:de', 'false:de', 'true:en', 'true:en'])
  })
})
