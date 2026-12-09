<script lang="ts">
  import Dialog from './Dialog.svelte'
  import type { LinkAnalysis, LinkWarning } from '../lib/cleanUrl'

  let { link, onOpen, onCopy, onClose }: {
    link: LinkAnalysis
    onOpen: (url: string) => void
    onCopy: (url: string) => Promise<void>
    onClose: () => void
  } = $props()

  const target = $derived(link.finalUrl ?? link.url)
  let copyState = $state('')
  async function copy() {
    try {
      await onCopy(target)
      copyState = 'Copied'
    } catch (e) {
      copyState = `Could not copy: ${e instanceof Error ? e.message : String(e)}`
    }
  }

  function text(w: LinkWarning): string {
    switch (w) {
      case 'mismatch': return 'The link text shows a different site than the link goes to.'
      case 'idn': return `The site name uses international characters: ${link.unicodeHost} (${link.host}). Check that it is the site you expect.`
      case 'ip': return 'The link goes to a numeric IP address instead of a site name.'
      case 'userinfo': return 'The address has a user name before the site name, a common trick to hide the real site.'
      case 'http': return 'The connection to this site is not encrypted (http).'
    }
  }
</script>

<Dialog label="Open Link" {onClose} class="link-dialog">
  <p class="link-host">{link.host}</p>
  <p class="link-url">{link.url}</p>
  {#if link.finalUrl}
    <p class="link-final">This is a redirect. It leads to <span class="link-final-url">{link.finalUrl}</span></p>
  {/if}
  {#if link.warnings.length}
    <ul class="link-warnings">
      {#each link.warnings as w (w)}<li class="link-warning">{text(w)}</li>{/each}
    </ul>
  {/if}
  {#if copyState && copyState !== 'Copied'}<p class="copy-error" role="alert">{copyState}</p>{/if}
  <div class="actions">
    <button type="button" onclick={onClose}>Cancel</button>
    <span class="spacer"></span>
    <button type="button" onclick={copy}>{copyState === 'Copied' ? 'Copied' : 'Copy Link'}</button>
    <button type="button" class="suggested" onclick={() => { onOpen(target); onClose() }}>Open</button>
  </div>
</Dialog>

<style>
  .link-host {
    margin: 0 0 6px;
    font-size: 15pt;
    font-weight: 800;
    overflow-wrap: anywhere;
  }
  .link-url, .link-final-url {
    font-family: var(--font-mono, monospace);
    font-size: 90%;
    overflow-wrap: anywhere;
    user-select: text;
    -webkit-user-select: text;
  }
  .link-url { margin: 0 0 12px; color: var(--color-text-secondary); }
  .link-final { margin: 0 0 12px; }
  .link-warnings {
    margin: 0 0 12px;
    padding: 10px 12px 10px 30px;
    border-radius: var(--card-radius, 12px);
    background: color-mix(in srgb, var(--warning-bg-color, #e5a50a) 18%, transparent);
  }
  .link-warning + .link-warning { margin-top: 4px; }
  .copy-error { color: var(--color-danger); overflow-wrap: anywhere; }
  .actions { display: flex; gap: 6px; margin-top: 6px; }
  .spacer { flex: 1; }
  .actions button {
    min-height: 34px;
    padding: 0 16px;
    border: none;
    border-radius: var(--button-radius, 9px);
    background: color-mix(in srgb, currentColor 10%, transparent);
    color: inherit;
    font: inherit;
    font-weight: 700;
    cursor: pointer;
  }
  .actions button:hover { background: color-mix(in srgb, currentColor 15%, transparent); }
  .actions .suggested { background: var(--color-accent); color: var(--color-on-accent); }
  .actions .suggested:hover:not(:disabled) { background: var(--color-accent-hover); }
</style>
