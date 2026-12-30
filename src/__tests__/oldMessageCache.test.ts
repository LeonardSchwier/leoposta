import { describe, it, expect, beforeEach } from 'vitest'
import { queueCount } from '../lib/offlineQueue'
import { freshIndexedDB } from './helpers'

function seedOldDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('leoposta-queue', 1)
    open.onupgradeneeded = () => {
      open.result.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true })
      open.result.createObjectStore('messages', { keyPath: 'key' }).put({ key: 'k', message: { subject: 'old mail' } })
    }
    open.onsuccess = () => { open.result.close(); resolve() }
    open.onerror = () => reject(open.error)
  })
}

function storeNames(): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('leoposta-queue')
    open.onsuccess = () => {
      const names = Array.from(open.result.objectStoreNames)
      open.result.close()
      resolve(names)
    }
    open.onerror = () => reject(open.error)
  })
}

describe('the old browser message cache', () => {
  beforeEach(() => { globalThis.indexedDB = freshIndexedDB() })

  it('is deleted from the browser when the app opens its queue database', async () => {
    await seedOldDatabase()
    expect(await storeNames()).toContain('messages')
    expect(await queueCount()).toBe(0)
    expect(await storeNames()).toEqual(['draft-cleanup', 'outbox'])
  })
})
