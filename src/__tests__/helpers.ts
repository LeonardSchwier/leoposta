import { vi } from 'vitest'
import { mount } from 'svelte'
import type { Component } from 'svelte'
import { indexedDB as fakeIndexedDB } from 'fake-indexeddb'

export interface TestInit {
  method?: string
  body?: string
  headers?: Record<string, string>
  signal?: AbortSignal
}

export type FetchImpl = (input: string, init?: TestInit) => unknown

export function freshIndexedDB(): IDBFactory {
  return new (fakeIndexedDB.constructor as new () => IDBFactory)()
}

export function setFetch(impl: FetchImpl): void {
  globalThis.fetch = impl as unknown as typeof fetch
}

export function fetchMock() {
  return vi.mocked(globalThis.fetch)
}

export function mountWith<P extends Record<string, unknown>, E extends Record<string, unknown> = Record<string, never>>(
  component: unknown,
  target: HTMLElement,
  props: P,
): E {
  return mount(component as Component<P, E>, { target, props })
}

export function jsonResponse(status: number, body: unknown, statusText = 'x'): Response {
  return { ok: status < 400, status, statusText, json: async () => body } as unknown as Response
}

export interface SentBody {
  subject: string
  to?: string[]
  cc?: string[]
  bcc?: string[]
  body?: string
  bodyHtml?: string
  replaceUid?: string
  attachments?: unknown[]
  inReplyTo?: string
  references?: string
}

export function parseBody(init?: TestInit): SentBody {
  return JSON.parse(init?.body ?? '{}') as SentBody
}

export function lastFetchCalls(): [string, TestInit | undefined][] {
  return vi.mocked(globalThis.fetch).mock.calls as unknown as [string, TestInit | undefined][]
}
