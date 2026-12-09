import { describe, it, expect } from 'vitest'
import { get } from 'svelte/store'
import { pwaUpdate, watchPwaUpdates, checkPwaUpdate } from '../lib/pwaUpdate'

describe('PWA updates', () => {
  it('a waiting service worker offers Reload, which activates it; focus asks the registration for news', async () => {
    const calls: unknown[] = []
    let needRefresh: (() => void) | undefined
    let registered: ((url: string, reg: ServiceWorkerRegistration | undefined) => void) | undefined
    watchPwaUpdates(((opts: { onNeedRefresh?: () => void, onRegisteredSW?: (url: string, reg: ServiceWorkerRegistration | undefined) => void }) => {
      needRefresh = opts.onNeedRefresh
      registered = opts.onRegisteredSW
      return async (reload?: boolean) => { calls.push(['update', reload]) }
    }) as never)
    expect(get(pwaUpdate)).toBeNull()
    registered?.('/sw.js', { update: async () => { calls.push('check') } } as unknown as ServiceWorkerRegistration)
    checkPwaUpdate()
    needRefresh?.()
    await get(pwaUpdate)!()
    expect(calls).toEqual(['check', ['update', true]])
  })
})
