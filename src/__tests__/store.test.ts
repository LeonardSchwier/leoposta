import { describe, it, expect } from 'vitest'
import { get } from 'svelte/store'
import { store, setMessages, setActiveFolder, getState, selectMessage, deleteMessage, deleteMessages, extendSelectionTo, toggleSelection } from '../store'
import type { MailMessage } from '../store'

function makeMessage(id: string): MailMessage {
  return {
    id,
    from: 'test@example.com',
    to: ['me@example.com'],
    subject: `Msg ${id}`,
    body: `Body ${id}`,
    date: new Date().toISOString(),
    flags: [],
    folder: 'INBOX',
    headers: {}
  }
}

describe('Mail Store', () => {
  it('should have initial state', () => {
    const state = get(store)
    expect(state.activeFolder).toBe('INBOX')
    expect(state.messages).toEqual([])
    expect(state.unreadCount).toBe(0)
  })

  it('should set messages', () => {
    const message: MailMessage = {
      id: '1',
      from: 'test@example.com',
      to: ['me@example.com'],
      cc: [],
      bcc: [],
      subject: 'Test',
      body: 'Hello',
      bodyHtml: '',
      date: new Date().toISOString(),
      flags: [],
      attachments: [],
      folder: 'INBOX',
      headers: {}
    }
    setMessages([message])
    expect(get(store).messages).toHaveLength(1)
    expect(getState().messages).toHaveLength(1)
  })

  it('should switch active folder and clear messages', () => {
    setMessages(
      [
        {
          id: '1',
          from: 'test@example.com',
          to: ['me@example.com'],
          subject: 'Test',
          body: 'Hello',
          date: new Date().toISOString(),
          flags: [],
          folder: 'INBOX',
          headers: {}
        }
      ] as MailMessage[]
    )
    setActiveFolder('Sent')
    const state = get(store)
    expect(state.activeFolder).toBe('Sent')
    expect(state.messages).toEqual([])
  })

  describe('deleteMessage selection behaviour', () => {
    it('selects the next message when the selected one is deleted from the middle', () => {
      setMessages([makeMessage('1'), makeMessage('2'), makeMessage('3')])
      selectMessage('2')
      deleteMessage('2')
      const state = get(store)
      expect(state.messages.map(m => m.id)).toEqual(['1', '3'])
      expect(state.selectedMessageId).toBe('3')
    })

    it('selects the previous message when the selected one is the last in the list', () => {
      setMessages([makeMessage('1'), makeMessage('2'), makeMessage('3')])
      selectMessage('3')
      deleteMessage('3')
      const state = get(store)
      expect(state.messages.map(m => m.id)).toEqual(['1', '2'])
      expect(state.selectedMessageId).toBe('2')
    })

    it('selects the first message when the selected one is the first in the list', () => {
      setMessages([makeMessage('1'), makeMessage('2')])
      selectMessage('1')
      deleteMessage('1')
      expect(get(store).selectedMessageId).toBe('2')
    })

    it('a message dropped because it is gone on the server selects nothing else (it would be marked read unasked)', () => {
      setMessages([makeMessage('1'), makeMessage('2'), makeMessage('3')])
      selectMessage('2')
      deleteMessages(['2'], { selectNext: false })
      const state = get(store)
      expect(state.messages.map(m => m.id)).toEqual(['1', '3'])
      expect(state.selectedMessageId).toBeNull()
      expect(state.selectedIds).toEqual([])
    })

    it('selectNext: false keeps the selection when another message is dropped', () => {
      setMessages([makeMessage('1'), makeMessage('2')])
      selectMessage('1')
      deleteMessages(['2'], { selectNext: false })
      expect(get(store).selectedMessageId).toBe('1')
    })

    it('clears the selection when the only message is deleted', () => {
      setMessages([makeMessage('1')])
      selectMessage('1')
      deleteMessage('1')
      const state = get(store)
      expect(state.messages).toEqual([])
      expect(state.selectedMessageId).toBeNull()
    })

    it('keeps the selection when a different message is deleted', () => {
      setMessages([makeMessage('1'), makeMessage('2'), makeMessage('3')])
      selectMessage('2')
      deleteMessage('1')
      const state = get(store)
      expect(state.messages.map(m => m.id)).toEqual(['2', '3'])
      expect(state.selectedMessageId).toBe('2')
    })
  })

  describe('multi-select', () => {
    it('selectMessage collapses a previous multi-selection to a singleton and sets the anchor', () => {
      setMessages([makeMessage('1'), makeMessage('2'), makeMessage('3')])
      selectMessage('1')
      extendSelectionTo('3')
      expect(get(store).selectedIds).toEqual(['1', '2', '3'])
      selectMessage('2')
      const state = get(store)
      expect(state.selectedIds).toEqual(['2'])
      expect(state.selectedMessageId).toBe('2')
      expect(state.selectionAnchorId).toBe('2')
    })

    it('extendSelectionTo selects the range from anchor down to the target', () => {
      setMessages([makeMessage('1'), makeMessage('2'), makeMessage('3'), makeMessage('4')])
      selectMessage('1')
      extendSelectionTo('3')
      const state = get(store)
      expect(state.selectedIds).toEqual(['1', '2', '3'])
      expect(state.selectedMessageId).toBe('3')
      expect(state.selectionAnchorId).toBe('1')
    })

    it('extendSelectionTo selects the range from anchor up to the target', () => {
      setMessages([makeMessage('1'), makeMessage('2'), makeMessage('3'), makeMessage('4')])
      selectMessage('4')
      extendSelectionTo('2')
      const state = get(store)
      expect(state.selectedIds).toEqual(['2', '3', '4'])
      expect(state.selectedMessageId).toBe('2')
      expect(state.selectionAnchorId).toBe('4')
    })

    it('extendSelectionTo shrinks the range when moving back towards the anchor', () => {
      setMessages([makeMessage('1'), makeMessage('2'), makeMessage('3'), makeMessage('4')])
      selectMessage('1')
      extendSelectionTo('4')
      extendSelectionTo('2')
      const state = get(store)
      expect(state.selectedIds).toEqual(['1', '2'])
      expect(state.selectedMessageId).toBe('2')
    })

    it('extendSelectionTo falls back to a singleton when the anchor is unknown', () => {
      setMessages([makeMessage('1'), makeMessage('2')])
      selectMessage(null)
      extendSelectionTo('2')
      const state = get(store)
      expect(state.selectedIds).toEqual(['2'])
      expect(state.selectedMessageId).toBe('2')
    })

    it('deleteMessages removes all given messages and selects the message after the active one', () => {
      setMessages([makeMessage('1'), makeMessage('2'), makeMessage('3'), makeMessage('4'), makeMessage('5')])
      selectMessage('2')
      extendSelectionTo('4')
      deleteMessages(['2', '3', '4'])
      const state = get(store)
      expect(state.messages.map(m => m.id)).toEqual(['1', '5'])
      expect(state.selectedMessageId).toBe('5')
      expect(state.selectedIds).toEqual(['5'])
    })

    it('deleteMessages selects the previous message when the active one was last', () => {
      setMessages([makeMessage('1'), makeMessage('2'), makeMessage('3')])
      selectMessage('3')
      deleteMessages(['2', '3'])
      const state = get(store)
      expect(state.messages.map(m => m.id)).toEqual(['1'])
      expect(state.selectedMessageId).toBe('1')
      expect(state.selectedIds).toEqual(['1'])
    })

    it('deleteMessages clears the selection when the list becomes empty', () => {
      setMessages([makeMessage('1'), makeMessage('2')])
      selectMessage('1')
      extendSelectionTo('2')
      deleteMessages(['1', '2'])
      const state = get(store)
      expect(state.messages).toEqual([])
      expect(state.selectedMessageId).toBeNull()
      expect(state.selectedIds).toEqual([])
    })

    it('deleteMessages keeps selection when the active message is not among the deleted', () => {
      setMessages([makeMessage('1'), makeMessage('2'), makeMessage('3'), makeMessage('4')])
      selectMessage('2')
      extendSelectionTo('3')
      deleteMessages(['3', '4'])
      const state = get(store)
      expect(state.messages.map(m => m.id)).toEqual(['1', '2'])
      expect(state.selectedMessageId).toBe('2')
      expect(state.selectedIds).toEqual(['2'])
    })
  })
})

describe('selection anchor and Ctrl+click', () => {
  const rows = () => ['1', '2', '3', '4'].map((id) => ({ id, from: 'a', to: [], subject: id, body: '', date: '2026-11-01T00:00:00Z', flags: [], folder: 'INBOX', headers: {} }))

  it('after the anchored message is removed, Shift extends from the open one', () => {
    setActiveFolder('INBOX')
    setMessages(rows())
    selectMessage('2')
    deleteMessage('2')
    extendSelectionTo('4')
    expect(getState().selectedIds).toEqual(['3', '4'])
  })

  it('an anchor that a reload dropped does not stick either', () => {
    setActiveFolder('INBOX')
    setMessages(rows())
    selectMessage('1')
    extendSelectionTo('2')
    setMessages(rows().slice(1))
    extendSelectionTo('4')
    expect(getState().selectedIds).toEqual(['2', '3', '4'])
  })

  it('toggleSelection adds and removes one row and keeps the others', () => {
    setActiveFolder('INBOX')
    setMessages(rows())
    selectMessage('1')
    toggleSelection('3')
    expect(getState().selectedIds).toEqual(['1', '3'])
    expect(getState().selectedMessageId).toBe('3')
    toggleSelection('3')
    expect(getState().selectedIds).toEqual(['1'])
    expect(getState().selectedMessageId).toBe('1')
    toggleSelection('1')
    expect(getState().selectedIds).toEqual([])
    expect(getState().selectedMessageId).toBeNull()
  })
})
