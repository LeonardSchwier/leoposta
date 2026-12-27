import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushSync, unmount } from 'svelte'
import DeliveryNotices from '../components/DeliveryNotices.svelte'
import { offlineStatus, type Delivery } from '../lib/offlineStatus'
import { fetchMock, jsonResponse, mountWith, setFetch } from './helpers'

const delivery = (id: string, extra: Partial<Delivery>): Delivery => ({ id, kind: 'no-copy', account: 'erika@example.test', to: 'anna@example.test', subject: id, at: '', ...extra })

describe('DeliveryNotices', () => {
  let target: HTMLElement
  let c: Record<string, never>
  const onReview = vi.fn()
  const show = (deliveries: Delivery[]) => flushSync(() => { offlineStatus.set({ accounts: [], deliveries }) })
  const buttons = () => [...target.querySelectorAll('button')]
  beforeEach(() => {
    target = document.body.appendChild(document.createElement('div'))
    onReview.mockReset()
    c = mountWith(DeliveryNotices, target, { onReview })
  })
  afterEach(() => { unmount(c); target.remove(); offlineStatus.set(null) })

  it('says that a mail without a Sent copy was delivered, and offers no way to send it', () => {
    show([delivery('Plan', {})])
    expect(target.textContent).toContain('“Plan” to anna@example.test was sent, but no copy could be saved in the Sent folder')
    expect(buttons().map((b) => b.textContent?.trim())).toEqual(['Dismiss'])
  })

  it('removes a notice on the server, and brings it back when that fails', async () => {
    show([delivery('Plan', {})])
    setFetch(vi.fn(async () => jsonResponse(500, { error: 'disk full' })))
    buttons()[0].click()
    flushSync()
    expect(target.querySelector('[data-testid="delivery-no-copy"]')).toBeNull()
    await vi.waitFor(() => { flushSync(); expect(target.textContent).toContain('disk full') })
    expect(target.querySelector('[data-testid="delivery-no-copy"]')).not.toBeNull()
    expect(String(fetchMock().mock.calls[0][0])).toContain('/api/deliveries/Plan')
  })

  it('an unknown or failed mail leads to the list where the user decides', () => {
    show([delivery('Plan', { kind: 'unknown', account: 'max@example.test' })])
    expect(target.textContent).toContain('“Plan” may already have been sent')
    buttons()[0].click()
    expect(onReview).toHaveBeenCalledWith('max@example.test')
    show([delivery('a', { kind: 'unknown' }), delivery('b', { kind: 'failed' })])
    expect(target.textContent).toContain('2 messages were not confirmed as sent')
    show([])
    expect(target.textContent?.trim()).toBe('')
  })
})
