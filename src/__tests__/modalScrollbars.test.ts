import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'

const css = readFileSync('src/app.css', 'utf8')
const selectors = [...css.matchAll(/([^{}]+)\{\s*scrollbar-width:\s*none;\s*\}/g)].map((m) => m[1].trim())

const hidden = (id: string) => {
  const el = document.getElementById(id)!
  return selectors.some((s) => el.matches(s))
}

const compose = '<div class="modal-back"><div role="dialog" aria-modal="true"><div id="compose-body"></div></div>{over}</div>'

function page(shell: string, body: string) {
  document.documentElement.dataset.shell = shell
  document.body.innerHTML = `<div class="app"><div id="list"></div></div>${body}`
}

afterEach(() => {
  delete document.documentElement.dataset.shell
  document.body.innerHTML = ''
})

describe('overlay scrollbars under dialogs in the desktop shell', () => {
  it('keeps every scrollbar while no dialog is open', () => {
    page('desktop', '')
    expect(hidden('list')).toBe(false)
  })
  it('hides the scrollbars behind a dialog and keeps those inside it', () => {
    page('desktop', compose.replace('{over}', ''))
    expect(hidden('list')).toBe(true)
    expect(hidden('compose-body')).toBe(false)
  })
  it('hides the scrollbars of a dialog that another dialog covers', () => {
    page('desktop', compose.replace('{over}', '<div class="dialog-back"><div role="dialog" aria-modal="true"><div id="top"></div></div></div>'))
    expect(hidden('compose-body')).toBe(true)
    expect(hidden('list')).toBe(true)
    expect(hidden('top')).toBe(false)
  })
  it('hides the scrollbars under the sidebar drawer', () => {
    page('desktop', '<main inert><div id="behind"></div></main>')
    expect(hidden('behind')).toBe(true)
    expect(hidden('list')).toBe(false)
  })
  it('leaves the browser scrollbars alone', () => {
    page('browser', compose.replace('{over}', ''))
    expect(hidden('list')).toBe(false)
  })
})
