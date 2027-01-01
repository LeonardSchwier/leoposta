import type { APIRequestContext, APIResponse } from '@playwright/test'
import { expect, test } from 'vitest'
import { withPreviousCopy } from './helpers-offline'

function setup(failure?: 'stop' | 'check' | 'interrupted') {
  const email = 'erika@example.test'
  const base = 'http://localhost'
  const status = {
    email, paused: '', state: 'idle', done: true, messages: 1, bodies: 1, failed: [],
    changes: { pending: 0, failed: 0 }
  }
  let interrupted = false
  let pending = 0
  let online = true
  let live = 'original'
  let copy = live
  const actions: string[] = []
  const response = (body: unknown, code = 200) =>
    ({ status: () => code, json: async () => structuredClone(body) } as APIResponse)
  const request = {
    async get(url: string) {
      expect(url).toBe(base + '/api/offline/status')
      if (pending && --pending === 0) status.state = 'idle'
      return response({ accounts: [status] })
    },
    async post(url: string, { data }: { data: { email: string, paused?: boolean } }) {
      expect(data.email).toBe(email)
      if (url === base + '/api/offline/pause') {
        expect(status.state).toBe('idle')
        actions.push(data.paused ? 'pause' : 'resume')
        if (data.paused && failure === 'interrupted' && !interrupted) {
          interrupted = true
          status.done = false
          status.state = 'syncing'
          pending = 2
        }
        if (!data.paused && !status.done) {
          status.done = true
          status.state = 'syncing'
          pending = 2
        }
        status.paused = data.paused ? 'user' : ''
        return response({ paused: data.paused })
      }
      expect(url).toBe(base + '/api/offline/sync')
      actions.push('refresh')
      if (!status.paused) copy = live
      return response({ started: true }, 202)
    }
  } as APIRequestContext
  function imap(command: 'stop-imap' | 'start-imap') {
    actions.push(command)
    online = command === 'start-imap'
    if (!online && failure === 'stop') throw new Error('exit check failed')
  }
  const run = () => withPreviousCopy({ request, base, email, messages: 1, imap }, async () => {
    expect(status.done).toBe(true)
    actions.push('change')
    live = 'replacement'
    return live
  }, async () => {
    actions.push('check')
    expect(online).toBe(false)
    expect(status.paused).toBe('')
    expect(copy).toBe('original')
    if (failure === 'check') throw new Error('offline check failed')
  })
  return { run, actions, state: () => ({ online, paused: status.paused }) }
}

test('a refresh after a same-size mailbox change preserves the previous copy until disconnection', async () => {
  const s = setup()
  expect(await s.run()).toBe('replacement')
  expect(s.actions).toEqual(['pause', 'change', 'refresh', 'stop-imap', 'resume', 'check', 'start-imap'])
  expect(s.state()).toEqual({ online: true, paused: '' })
})

test('an interrupted copy finishes before the mailbox changes', async () => {
  const s = setup('interrupted')
  expect(await s.run()).toBe('replacement')
  expect(s.actions).toEqual(['pause', 'resume', 'pause', 'change', 'refresh', 'stop-imap', 'resume', 'check', 'start-imap'])
  expect(s.state()).toEqual({ online: true, paused: '' })
})

test.each(['stop', 'check'] as const)('restores IMAP and the copy after a failed %s', async failure => {
  const s = setup(failure)
  await expect(s.run()).rejects.toThrow(failure === 'stop' ? 'exit check failed' : 'offline check failed')
  expect(s.actions).toContain('start-imap')
  expect(s.state()).toEqual({ online: true, paused: '' })
})
