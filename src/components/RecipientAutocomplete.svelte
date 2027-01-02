<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte'
  import { createContactsCache, type Contact } from '../lib/contacts'
  import { ContactsAPI } from '../api/index'
  import type { Attachment } from 'svelte/attachments'
  import { createDebouncer } from '../lib/debounce'
  import { segments, splitRecipients, recipientAddress } from '../lib/recipients'

  let {
    value = $bindable(''),
    id = undefined,
    placeholder = 'recipient@example.com',
    maxSuggestions = 8
  }: {
    value: string
    id?: string
    placeholder?: string
    maxSuggestions?: number
  } = $props()

  let input: HTMLInputElement
  let list: HTMLDivElement | undefined = $state()
  let suggestionsFor = ''

  const fetcher = {
    fetchBooks: async () => (await ContactsAPI.addressBooks()).addressBooks ?? [],
    fetchContacts: async (uri: string) => ((await ContactsAPI.contacts(uri)).contacts ?? []).map((c) => ({ ...c, name: c.name ?? '', email: c.email ?? '' }))
  }
  const cache = createContactsCache({ fetcher })

  let suggestions: Contact[] = $state([])
  let suggestionIndex = $state(-1)
  let cacheReady = $state(false)
  const refresh = createDebouncer(120)
  const follow: Attachment = () => {
    if (!cacheReady) return
    const v = value
    refresh.run(() => refreshFromToken(v))
  }
  const blurClear = createDebouncer(150)

  onMount(() => {
    void (async () => {
      try {
        const b = await fetcher.fetchBooks()
        await Promise.allSettled(b.map((book: { uri: string }) => cache.loadContacts(book.uri)))
      } catch {
      }
      cacheReady = true
    })()
  })

  onDestroy(() => {
    refresh.cancel()
    blurClear.cancel()
  })

  function activeToken(v: string): string {
    const { parts, quoted } = segments(v)
    return quoted ? '' : (parts[parts.length - 1] ?? '').trim()
  }

  function searchText(token: string): string {
    const lt = token.lastIndexOf('<')
    return (lt === -1 ? token : token.slice(lt + 1)).replace(/>$/, '').trim()
  }

  function refreshFromToken(v: string): void {
    suggestionsFor = v
    const token = searchText(activeToken(v))
    if (!token) {
      suggestions = []
      suggestionIndex = -1
      return
    }
    const taken = new Set(splitRecipients(v).map((p) => recipientAddress(p).toLowerCase()))
    suggestions = cache
      .matches(token, maxSuggestions + taken.size)
      .filter((c) => !taken.has(c.email.toLowerCase()))
      .slice(0, maxSuggestions)
    suggestionIndex = -1
  }

  function catchUp(): void {
    if (!cacheReady || suggestionsFor === value) return
    refresh.cancel()
    refreshFromToken(value)
  }

  function typedAddress(): string {
    const raw = activeToken(value)
    return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(recipientAddress(raw)) ? raw : ''
  }

  function choice(): string {
    if (suggestionIndex >= 0) return suggestions[suggestionIndex].email
    return typedAddress() || suggestions[0].email
  }

  function move(step: number): void {
    suggestionIndex = Math.min(Math.max(suggestionIndex + step, 0), suggestions.length - 1)
    void tick().then(() => list?.querySelector('.active')?.scrollIntoView?.({ block: 'nearest' }))
  }

  function dismiss(): void {
    suggestions = []
    suggestionIndex = -1
  }

  function commit(text: string): void {
    const email = text.trim()
    const key = recipientAddress(email).toLowerCase()
    if (!key) return
    const { parts } = segments(value)
    const keep = parts
      .slice(0, Math.max(parts.length - 1, 0))
      .map((p) => p.trim())
      .filter((p) => p.length > 0 && recipientAddress(p).toLowerCase() !== key)
    value = keep.length ? keep.join(', ') + ', ' + email : email
    if (input) input.value = value
    suggestions = []
    suggestionIndex = -1
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (['ArrowDown', 'ArrowUp', 'Tab', ',', 'Enter'].includes(e.key)) catchUp()
    const open = suggestions.length > 0
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!open) return
      e.preventDefault()
      move(e.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (e.key === 'Escape') {
      if (!open) return
      e.preventDefault()
      dismiss()
      return
    }
    if (e.key === 'Tab') {
      if (!open) return
      if (suggestionIndex < 0 && typedAddress()) { dismiss(); return }
      e.preventDefault()
      commit(choice())
      return
    }
    if (e.key === ',') {
      if (segments(value).open) return
      commit(open ? choice() : activeToken(value))
      return
    }
    if (e.key === 'Enter') {
      if (segments(value).quoted) {
        e.preventDefault()
        return
      }
      const text = open ? choice() : activeToken(value)
      if (!text) return
      e.preventDefault()
      commit(text)
    }
  }

  function onRowMouseDown(e: MouseEvent, c: Contact): void {
    e.preventDefault()
    if (suggestionsFor !== value || input.value !== value || !suggestions.includes(c)) return
    commit(c.email)
  }

  function onBlur(): void {
    blurClear.run(() => {
      suggestions = []
      suggestionIndex = -1
    })
  }
</script>

<div class="ra">
  <input
    class="ra-input"
    {id}
    bind:this={input}
    type="text"
    autocomplete="off"
    spellcheck={false}
    bind:value={value}
    {@attach follow}
    placeholder={placeholder}
    onkeydown={onKeyDown}
    onblur={onBlur}
  />
  {#if suggestions.length}
    <div class="suggestions" role="listbox" bind:this={list}>
      {#each suggestions as c, i (c.email)}
        <div
          class="suggestion"
          class:active={suggestionIndex === i}
          role="option"
          tabindex={-1}
          aria-selected={suggestionIndex === i ? 'true' : 'false'}
          onmousedown={(e) => onRowMouseDown(e, c)}
        >
          <span class="sug-name">{c.name}</span>
          <span class="sug-email">{c.email}</span>
          {#if c.org}
            <span class="sug-org">{c.org}</span>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .ra {
    position: relative;
  }
  .ra .suggestions {
    position: absolute;
    top: 100%;
    left: 0;
    width: 100%;
    margin-top: 4px;
    background: var(--color-bg);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.08);
    z-index: 50;
    overflow: auto;
    max-height: 220px;
  }
  .ra .suggestion {
    display: flex;
    align-items: baseline;
    gap: 8px;
    padding: 8px 12px;
    cursor: pointer;
    font-size: 13px;
    color: var(--color-text);
    border-bottom: 1px solid var(--color-border);
  }
  .ra .suggestion:last-child {
    border-bottom: none;
  }
  .ra .suggestion.active,
  .ra .suggestion:hover {
    background: var(--color-selected);
  }
  .sug-name {
    font-weight: 500;
  }
  .sug-email {
    color: var(--color-text-secondary);
    font-size: 12px;
  }
  .sug-org {
    color: var(--color-text-secondary);
    font-size: 12px;
    margin-left: auto;
  }
</style>
