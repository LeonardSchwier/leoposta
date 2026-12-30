<script lang="ts">
  import { onMount } from 'svelte'
  import { ContactsAPI, type ApiContact } from '../api'
  import { findDuplicates, mergeCards, previewFields, referencedByList, type DuplicateGroup, type Merged } from '../lib/contactMerge'
  import Dialog from './Dialog.svelte'

  let { book, onClose, onChanged }: { book: string, onClose: () => void, onChanged: () => void } = $props()

  interface Choice { group: DuplicateGroup<ApiContact>, merged: Merged<ApiContact>, ticked: boolean }

  let choices = $state.raw<Choice[]>([])
  let loading = $state(true)
  let merging = $state(false)
  let problem = $state('')
  let done = $state('')
  let pending = 0
  let removed = 0
  let ticked = $state<boolean[]>([])

  async function read(): Promise<ApiContact[]> {
    const data = await ContactsAPI.contacts(book, undefined, true)
    if (data.offline) throw new Error('Merging needs the server. The copy on this computer is shown now.')
    return data.contacts ?? []
  }

  async function look() {
    loading = true
    try {
      const all = await read()
      choices = findDuplicates(all).map((group) => {
        const merged = mergeCards(group.cards)
        if (!merged.blocked && referencedByList(all, merged.remove.map((c) => c.uid))) merged.blocked = 'belongs to a distribution list'
        return { group, merged, ticked: group.sameAddress && !merged.blocked && !merged.lost.length }
      })
      ticked = choices.map((c) => c.ticked)
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e)
    } finally {
      loading = false
    }
  }

  const cardKey = (c: ApiContact) => c.href ?? c.uid

  async function mergeOne(choice: Choice) {
    const fresh = await read()
    const now = new Map(fresh.map((c) => [cardKey(c), c]))
    if (choice.group.cards.some((c) => now.get(cardKey(c))?.vcf !== c.vcf)) throw new Error('The contacts changed meanwhile. Look for duplicates again.')
    const { keep, remove, vcf } = choice.merged
    if (referencedByList(fresh, remove.map((c) => c.uid))) throw new Error('A contact belongs to a distribution list. Look for duplicates again.')
    const saved = await ContactsAPI.saveContact(book, vcf, keep.href)
    if (saved?.queued) throw new Error('The server cannot be reached. Nothing was deleted; the merged card is saved when it is back.')
    for (const card of remove) {
      const result = await ContactsAPI.deleteContact(book, card.uid, card.href)
      if (result?.queued) pending++
      else removed++
    }
  }

  const deleted = () => `${removed} duplicate card${removed === 1 ? '' : 's'} deleted.`

  function summary() {
    const confirmed = removed ? deleted() : ''
    if (!pending) return confirmed
    const waiting = pending + ' deletion' + (pending === 1 ? '' : 's') + ' pending server confirmation.'
    return [confirmed, waiting].filter(Boolean).join(' ')
  }

  async function merge() {
    if (merging) return
    merging = true
    problem = ''
    pending = 0
    removed = 0
    try {
      for (const [i, choice] of choices.entries()) if (ticked[i] && !choice.merged.blocked) await mergeOne(choice)
      done = pending ? summary() : `Merged. ${deleted()}`
    } catch (e) {
      problem = `${e instanceof Error ? e.message : String(e)}${summary() ? ` ${summary()}` : ''}`
    } finally {
      merging = false
      choices = []
      onChanged()
    }
  }

  onMount(() => { void look() })
</script>

<Dialog label="Duplicate Contacts" {onClose} wide>
  {#if loading}
    <p role="status">Looking for duplicates…</p>
  {:else if done}
    <p role="status">{done}</p>
  {:else if !choices.length && !problem}
    <p role="status">No duplicates found.</p>
  {/if}
  {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
  {#each choices as choice, i (cardKey(choice.merged.keep))}
    <fieldset>
      <label class="pick"><input type="checkbox" bind:checked={ticked[i]} disabled={merging || !!choice.merged.blocked} /> Merge {choice.group.cards.length} cards{choice.group.sameAddress ? '' : ' with the same name'}</label>
      <ul>{#each choice.group.cards as card (cardKey(card))}<li>{previewFields(card.vcf ?? '').join(' · ')}</li>{/each}</ul>
      {#if choice.merged.blocked}
        <p class="result">Cannot be merged here: one card {choice.merged.blocked}.</p>
      {:else}
        <p class="result">Result: {previewFields(choice.merged.vcf).join(' · ')} · {choice.merged.remove.length} deleted{choice.merged.lost.length ? `. Not kept: a second ${choice.merged.lost.join(', ')}` : ''}</p>
      {/if}
    </fieldset>
  {/each}
  <div class="actions">
    <button type="button" onclick={onClose}>{choices.length ? 'Cancel' : 'Close'}</button>
    {#if choices.length}<button type="button" class="suggested" onclick={merge} disabled={merging || !ticked.some(Boolean)}>{merging ? 'Merging…' : 'Merge ticked'}</button>{/if}
  </div>
</Dialog>

<style>
  fieldset { margin: 0 0 10px; padding: 8px 12px; border: 1px solid var(--color-border); border-radius: 10px; }
  .pick { display: flex; align-items: center; gap: 8px; font-weight: 600; }
  ul { margin: 6px 0; padding-left: 20px; overflow-wrap: anywhere; font-size: 13px; }
  .result { overflow-wrap: anywhere; white-space: pre-line; margin: 0; font-size: 13px; color: var(--color-text-secondary); }
  .problem { color: var(--color-danger); }
  .actions { display: flex; justify-content: flex-end; gap: 8px; }
  .actions button { min-height: 34px; padding: 0 16px; border: 1px solid var(--color-border); border-radius: var(--button-radius, 9px); background: transparent; color: inherit; font: inherit; cursor: pointer; }
  .actions .suggested { background: var(--color-accent); border-color: var(--color-accent); color: var(--color-on-accent); }
  .actions button:disabled { opacity: 0.5; cursor: default; }
</style>
