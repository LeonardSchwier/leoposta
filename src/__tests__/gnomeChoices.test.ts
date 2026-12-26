import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'

const css = readFileSync('src/styles/gnome.css', 'utf8')

function applied(markup: string) {
  document.head.innerHTML = `<style>${css}</style>`
  document.documentElement.dataset.platform = 'gnome'
  document.body.innerHTML = markup
  return getComputedStyle(document.querySelector('input')!)
}

afterEach(() => {
  delete document.documentElement.dataset.platform
  document.head.innerHTML = ''
  document.body.innerHTML = ''
})

describe('gnome check boxes and radio buttons', () => {
  it('draws a check box outside Preferences itself', () => {
    const box = applied('<input type="checkbox">')
    expect(box.appearance).toBe('none')
    expect(box.borderRadius).toBe('5px')
  })
  it('keeps a radio button round', () => {
    const radio = applied('<input type="radio">')
    expect(radio.appearance).toBe('none')
    expect(radio.borderRadius).toBe('50%')
  })
  it('leaves the switches in Preferences alone', () => {
    expect(applied('<div class="settings-modal"><input type="checkbox"></div>').appearance).not.toBe('none')
  })
})
