<script lang="ts">
  import { tick } from 'svelte'
  import Dialog from './Dialog.svelte'
  import Icon from './Icon.svelte'
  import type { IconName } from '../lib/icons'
  import { focusOnMount } from './attach'

  let { onFormat, onLinkStart, onLinkCancel, onLink }: {
    onFormat: (command: string, value?: string) => void
    onLinkStart: () => Range | undefined
    onLinkCancel: (range?: Range) => void
    onLink: (address: string, range?: Range) => void
  } = $props()

  const BUTTONS: { command: string, label: string, icon: IconName }[] = [
    { command: 'bold', label: 'Bold', icon: 'bold' },
    { command: 'italic', label: 'Italic', icon: 'italic' },
    { command: 'underline', label: 'Underline', icon: 'underline' },
    { command: 'insertUnorderedList', label: 'Bulleted list', icon: 'rules' },
    { command: 'insertOrderedList', label: 'Numbered list', icon: 'numbered-list' },
  ]
  const CHOICES: { command: string, label: string, icon: IconName, options: { value: string, label: string }[] }[] = [
    { command: 'fontSize', label: 'Text size', icon: 'text-size', options: [{ value: '2', label: 'Small' }, { value: 'default', label: 'Normal' }, { value: '4', label: 'Large' }, { value: '5', label: 'Very large' }] },
    { command: 'foreColor', label: 'Text colour', icon: 'text-colour', options: [{ value: 'default', label: 'Default' }, { value: '#e01b24', label: 'Red' }, { value: '#218a57', label: 'Green' }, { value: '#2b7bd6', label: 'Blue' }, { value: '#b86200', label: 'Orange' }, { value: '#9b4fc0', label: 'Purple' }] },
  ]

  let open = $state('')
  let linking = $state<{ range?: Range } | null>(null)
  let address = $state('')
  let problem = $state('')

  function choose(command: string, value: string) {
    open = ''
    onFormat(command, value)
  }

  function onBarKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !open) return
    e.preventDefault()
    e.stopPropagation()
    open = ''
  }

  function openLink() {
    open = ''
    address = ''
    problem = ''
    linking = { range: onLinkStart() }
  }

  async function cancelLink() {
    const range = linking?.range
    linking = null
    await tick()
    onLinkCancel(range)
  }

  function complete(typed: string): string | null {
    if (!typed || /\s/.test(typed)) return null
    const full = /^(?:https?:\/\/|mailto:)/i.test(typed) ? typed
      : /^[^/:@]+@[^/:@]+\.[^/:@]+$/.test(typed) ? `mailto:${typed}`
        : typed.includes('://') ? '' : `https://${typed}`
    if (/^mailto:/i.test(full)) return /^mailto:[^@]+@[^@]+$/i.test(full) ? full : null
    try { return new URL(full).username ? null : full } catch { return null }
  }

  function addLink(e: SubmitEvent) {
    e.preventDefault()
    const full = complete(address.trim())
    if (!full) { problem = 'Enter a web address or e-mail address.'; return }
    const range = linking?.range
    linking = null
    onLink(full, range)
  }
</script>

<svelte:document onkeydown={onBarKeydown} />

<div class="format-bar" role="toolbar" tabindex="-1" aria-label="Formatting">
  {#each BUTTONS as b (b.command)}
    <button type="button" title={b.label} aria-label={b.label} onmousedown={(e) => e.preventDefault()} onclick={() => onFormat(b.command)}><Icon name={b.icon} /></button>
  {/each}
  <button type="button" title="Link" aria-label="Link" onmousedown={(e) => e.preventDefault()} onclick={openLink}><Icon name="link" /></button>
  {#each CHOICES as c (c.command)}
    <button type="button" title={c.label} aria-label={c.label} aria-expanded={open === c.command} onmousedown={(e) => e.preventDefault()} onclick={() => { open = open === c.command ? '' : c.command }}><Icon name={c.icon} /></button>
  {/each}
  <button type="button" title="Remove formatting" aria-label="Remove formatting" onmousedown={(e) => e.preventDefault()} onclick={() => onFormat('removeFormat')}><Icon name="clear-format" /></button>
  {#each CHOICES as c (c.command)}
    {#if open === c.command}
      <div class="choices" role="group" aria-label={c.label}>
        {#each c.options as o (o.value)}
          <button type="button" style={c.command === 'foreColor' && o.value !== 'default' ? `color:${o.value}` : ''} onmousedown={(e) => e.preventDefault()} onclick={() => choose(c.command, o.value)}>{o.label}</button>
        {/each}
      </div>
    {/if}
  {/each}
</div>

{#if linking}
  <Dialog label="Add Link" onClose={cancelLink}>
    <form onsubmit={addLink}>
      <label>Address
        <input type="text" bind:value={address} autocomplete="off" {@attach focusOnMount} />
      </label>
      {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
      <div class="actions">
        <button type="button" onclick={cancelLink}>Cancel</button>
        <button type="submit" class="suggested">Add</button>
      </div>
    </form>
  </Dialog>
{/if}

<style>
  .format-bar { display: flex; flex-wrap: wrap; gap: 2px; margin-bottom: 4px; }
  .format-bar button {
    min-width: 32px;
    min-height: 30px;
    padding: 0 8px;
    border: none;
    border-radius: var(--button-radius, 9px);
    background: transparent;
    color: inherit;
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .format-bar button:hover, .format-bar button[aria-expanded="true"] { background: var(--color-hover); }
  .choices { flex-basis: 100%; display: flex; flex-wrap: wrap; gap: 2px; }
  @media (max-width: 600px) { .format-bar button { min-width: 40px; min-height: 40px; } }
  form, label { display: flex; flex-direction: column; gap: 8px; }
  input { min-height: 34px; padding: 0 10px; border: 1px solid var(--color-border); border-radius: var(--button-radius, 9px); background: transparent; color: inherit; font: inherit; }
  .problem { margin: 0; color: var(--color-danger); }
  .actions { display: flex; justify-content: flex-end; gap: 8px; }
  .actions button { min-height: 34px; padding: 0 16px; border: 1px solid var(--color-border); border-radius: var(--button-radius, 9px); background: transparent; color: inherit; font: inherit; cursor: pointer; }
  .actions .suggested { background: var(--color-accent); border-color: var(--color-accent); color: var(--color-on-accent); }
</style>
