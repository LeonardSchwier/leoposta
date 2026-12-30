import { describe, it, expect, afterEach } from 'vitest'
import { fakeBackend, startApp, mail, type Backend } from './appHarness'

let app: Awaited<ReturnType<typeof startApp>>
let backend: Backend
afterEach(() => app.stop())

const flagged = () => backend.calls.filter((c) => c.path.endsWith('/flags')).map((c) => `${c.path.split('/')[2]} +${c.body.add} -${c.body.remove}`).sort()
const moved = () => backend.calls.filter((c) => c.path.endsWith('/move')).map((c) => `${c.path.split('/')[2]} ${c.body.to}`).sort()
const menu = () => app.all('.context-menu .item-label').map((e) => e.textContent!)
const item = (label: string) => app.all<HTMLButtonElement>('[role="menuitem"]').find((b) => b.querySelector('.item-label')!.textContent === label)!

async function selectTwo() {
  backend = fakeBackend()
  backend.lists.INBOX = [mail('1'), mail('2', { flags: ['\\Seen', '\\Flagged'] }), mail('3')]
  app = await startApp()
  await app.click(app.row('1'))
  await app.click(app.row('2'), { shiftKey: true })
}
async function openMenu(n: string) {
  app.row(n).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  await app.settle()
}
async function pickFolder(name: string) {
  await app.click(app.all('.picker .target').find((b) => b.textContent!.trim() === name)!)
}

describe('actions on several selected mails', () => {
  it('only loads the surviving selection when deleting a range selected from the bottom up', async () => {
    backend = fakeBackend()
    backend.lists.INBOX = ['1', '2', '3', '4', '5'].map(id => mail(id))
    app = await startApp()
    await app.click(app.row('4'))
    await app.click(app.row('1'), { shiftKey: true })
    backend.calls.length = 0
    await app.press('d', {}, document.body)
    const bodies = backend.calls.filter(c => c.method === 'GET' && /^\/message\/\d+$/.test(c.path))
    expect(bodies.map(c => c.path)).toEqual(['/message/5'])
    expect(backend.calls.filter(c => c.method === 'DELETE')).toHaveLength(4)
  })

  it('the context menu names them all and has one Move to… entry', async () => {
    await selectTwo()
    await openMenu('1')
    expect(menu()).toContain('Mark as Unread (2)')
    expect(menu()).toContain('Star (2)')
    expect(menu().filter((l) => l.startsWith('Move'))).toEqual(['Move to… (2)'])
    await app.click(item('Star (2)'))
    expect(flagged()).toEqual(['1 +\\Flagged -'])
  })

  it('context menu Mark as Unread and Move to… act on every selected mail', async () => {
    await selectTwo()
    await openMenu('1')
    await app.click(item('Mark as Unread (2)'))
    expect(flagged()).toEqual(['1 + -\\Seen', '2 + -\\Seen'])
    await openMenu('1')
    await app.click(item('Move to… (2)'))
    await pickFolder('Work')
    expect(moved()).toEqual(['1 Work', '2 Work'])
  })

  it('the keys s, u and v act on every selected mail', async () => {
    await selectTwo()
    await app.press('s', {}, document.body)
    expect(flagged()).toEqual(['1 +\\Flagged -'])
    await app.press('s', {}, document.body)
    expect(flagged()).toEqual(['1 + -\\Flagged', '1 +\\Flagged -', '2 + -\\Flagged'])
    backend.calls.length = 0
    await app.press('u', {}, document.body)
    expect(flagged()).toEqual(['1 + -\\Seen', '2 + -\\Seen'])
    await app.press('v', {}, document.body)
    await pickFolder('Work')
    expect(moved()).toEqual(['1 Work', '2 Work'])
  })

  it('the reading pane toolbar acts on every selected mail', async () => {
    await selectTwo()
    await app.click(app.target.querySelector('.message-view button[aria-label="Mark as junk"]')!)
    expect(backend.calls.filter((c) => c.path.endsWith('/move')).map((c) => c.path.split('/')[2]).sort()).toEqual(['1', '2'])
  })

  it('a right-click on a mail outside the selection acts on that one only', async () => {
    await selectTwo()
    await openMenu('3')
    await app.click(item('Move to…'))
    await pickFolder('Work')
    expect(moved()).toEqual(['3 Work'])
  })
})
