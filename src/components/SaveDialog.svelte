<script lang="ts">
  import Dialog from './Dialog.svelte'
  import Icon from './Icon.svelte'
  import { pickFolder } from '../lib/shell'
  import { folderLabel, type SaveRequest } from '../lib/saveRequest'

  let { request }: { request: SaveRequest } = $props()

  const initial = () => request.dir
  let dir = $state(initial())
  let remember = $state(false)
  let picking = $state(false)
  let error = $state('')
  let answered = false

  function answer(save: boolean) {
    if (answered) return
    answered = true
    request.answer(save ? { dir, remember } : null)
  }

  async function choose() {
    if (picking) return
    picking = true
    error = ''
    try {
      const chosen = await pickFolder(dir)
      if (chosen) dir = chosen
    } catch (e) {
      error = `The folder could not be chosen: ${e instanceof Error ? e.message : String(e)}`
    } finally {
      picking = false
    }
  }
</script>

<Dialog label="Save Attachment" onClose={() => answer(false)} class="save-dialog">
  <p class="file">“{request.filename}”</p>
  <div class="folder-row">
    <Icon name="folder" />
    <div class="folder-text">
      <span class="folder-name" data-testid="save-folder">{folderLabel(dir)}</span>
      {#if dir}<span class="folder-path">{dir}</span>{/if}
    </div>
    <button type="button" class="choose" disabled={picking} onclick={choose}>Choose Folder…</button>
  </div>
  <label class="remember">
    <input type="checkbox" bind:checked={remember} />
    Remember this folder and don't ask again
  </label>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  <div class="actions">
    <button type="button" onclick={() => answer(false)}>Cancel</button>
    <span class="spacer"></span>
    <button type="button" class="suggested" disabled={picking} onclick={() => answer(true)}>Save</button>
  </div>
</Dialog>

<style>
  .file { margin: 0 0 12px; font-weight: 700; overflow-wrap: anywhere; }
  .folder-row { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-radius: var(--card-radius, 12px); background: color-mix(in srgb, currentColor 6%, transparent); }
  .folder-text { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .folder-name { font-weight: 600; }
  .folder-path { font-size: 85%; color: var(--color-text-secondary); overflow-wrap: anywhere; }
  .remember { display: flex; align-items: center; gap: 8px; margin: 14px 0 4px; cursor: pointer; }
  .remember input { width: 16px; height: 16px; accent-color: var(--color-accent); }
  .error { color: var(--color-danger); overflow-wrap: anywhere; }
  .actions { display: flex; gap: 6px; margin-top: 12px; }
  .spacer { flex: 1; }
  .actions button, .choose {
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
  .actions button:hover, .choose:hover { background: color-mix(in srgb, currentColor 15%, transparent); }
  .actions button:disabled, .choose:disabled { opacity: .6; cursor: default; }
  .actions .suggested { background: var(--color-accent); color: var(--color-on-accent); }
  .actions .suggested:hover:not(:disabled) { background: var(--color-accent-hover); }
</style>
