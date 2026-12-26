import { afterEach, describe, expect, it } from 'vitest'
import { get } from 'svelte/store'
import { layout, layoutFor, startLayout } from '../lib/layout'
import { shellState, type ShellAppearance } from '../lib/shell'

const width = (w: number) => Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: w })
const resize = (w: number) => { width(w); window.dispatchEvent(new Event('resize')) }

afterEach(() => { shellState.set(null); width(1024) })

describe('layout breakpoints in sp', () => {
  it('is wide above 860, medium from 500 to 860 and narrow below 500', () => {
    expect([861, 860, 500, 499].map((w) => layoutFor(w))).toEqual(['wide', 'medium', 'medium', 'narrow'])
  })

  it('counts a larger text scale as less room and ignores a scale that is not positive', () => {
    expect(layoutFor(1200, 1.5)).toBe('medium')
    expect(layoutFor(700, 1.5)).toBe('narrow')
    expect(layoutFor(1024, 0)).toBe('wide')
  })

  it('follows window resizes and the text scale of the desktop shell, until stopped', () => {
    width(1024)
    const stop = startLayout()
    expect(get(layout)).toBe('wide')
    resize(700)
    expect(get(layout)).toBe('medium')
    resize(400)
    expect(get(layout)).toBe('narrow')
    resize(1024)
    shellState.set({ font: { family: 'Cantarell', sizePt: 11, textScale: 2 } } as ShellAppearance)
    expect(get(layout)).toBe('medium')
    stop()
    resize(400)
    expect(get(layout)).toBe('medium')
  })
})
