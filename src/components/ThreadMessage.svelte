<script lang="ts">
  import Banner from './Banner.svelte'
  import Icon from './Icon.svelte'
  import { MailAPI } from '../api'
  import type { Attachment, MailMessage } from '../store'
  import { preferences } from '../lib/preferences'
  import { sanitizeMail } from '../lib/sanitizeHtml'
  import { safeView } from '../lib/safeView'
  import { linkify } from '../lib/linkify'
  import { senderCheck } from '../lib/authCheck'
  import { signatureVerdict } from '../lib/pgp'
  import { certificateChangeText, imagesStayBlocked, isUnsigned, NOT_SIGNED } from '../lib/smime'
  import { startReply } from '../lib/reply'
  import { downloadAttachment, fileSaver, type Saved } from '../lib/attachmentDownload'
  import { desktopSaveDeps } from '../lib/saveRequest'

  let { message, onSaved }: { message: MailMessage, onSaved: (saved: Saved) => void } = $props()

  let allowRemote = $state(false)
  let original = $state(false)
  let downloading = $state(false)
  let downloadError = $state('')

  const rendered = $derived(message.bodyHtml
    ? sanitizeMail(message.bodyHtml, { allowRemoteImages: allowRemote, trackingProtection: $preferences.trackingProtection })
    : { html: '', trackers: 0 })
  const simplified = $derived($preferences.safeView && !original)
  const html = $derived(simplified ? safeView(rendered.html) : rendered.html)
  const segments = $derived(!message.bodyHtml && message.body ? linkify(message.body) : [])
  const check = $derived($preferences.authWarnings ? senderCheck(message) : { verified: '', warnings: [] as string[] })
  const signature = $derived(message.pgp?.signed ? signatureVerdict(message.pgp, message.fromAddress) : null)
  const certificateChange = $derived(certificateChangeText(message.pgp, message.fromAddress))
  const imagesLocked = $derived(imagesStayBlocked(message.pgp, !!signature?.trusted))
  const locked = $derived(!!message.pgp?.encrypted && !message.pgp.decrypted)
  const shown = $derived((message.attachments || []).filter((a) => !a.inline))
  const files = $derived(shown.filter((a) => !a.outside && !a.encrypted && a.id))
  const elsewhere = $derived(shown.length > files.length || !!message.pgp?.outside || !!message.invitation)

  async function download(att: Attachment) {
    if (downloading || !att.id) return
    downloading = true
    downloadError = ''
    try {
      const saved = await downloadAttachment(
        () => MailAPI.attachment(message.id, att.id as string, message.folder || ''),
        att.filename || 'attachment',
        fileSaver(window, desktopSaveDeps)
      )
      onSaved(saved)
    } catch (e) {
      downloadError = e instanceof Error ? e.message : String(e)
    } finally {
      downloading = false
    }
  }
</script>

<div class="thread-body">
  <p class="thread-meta">To: {message.to?.join(', ')}{#if message.cc?.length} · Cc: {message.cc.join(', ')}{/if}{#if check.verified} · {check.verified}{/if}</p>
  <div class="thread-actions" role="toolbar" aria-label="Actions for this message">
    <button type="button" onclick={() => void startReply(message, 'reply')}><Icon name="reply" /> Reply</button>
    <button type="button" onclick={() => void startReply(message, 'replyAll')}><Icon name="reply-all" /> Reply All</button>
    <button type="button" onclick={() => void startReply(message, 'forward')}><Icon name="forward" /> Forward</button>
  </div>
  {#if check.warnings.length}<Banner warning title={check.warnings.join(' ')} />{/if}
  {#if message.pgp?.encrypted && !locked}<p class="thread-meta">Encrypted message, decrypted below.</p>{/if}
  {#if isUnsigned(message.pgp)}<p class="thread-meta">{NOT_SIGNED}</p>{/if}
  {#if certificateChange}<Banner warning testId="certificate-changed" title={certificateChange} />{/if}
  {#if signature}<p class="thread-meta">{signature.label} {signature.who}</p>{/if}
  {#if locked}
    <p class="thread-meta">This message is encrypted and cannot be decrypted here. Open it in {message.folder} to unlock it.</p>
  {:else if message.bodyHtml}
    {#if !allowRemote && html.includes('data-remote-src')}
      <div class="remote-images-banner">{#if imagesLocked}Remote images stay blocked: without a verified signature they could send the decrypted text to someone else.{:else}Remote images blocked <button type="button" onclick={() => (allowRemote = true)}>Load images</button>{/if}</div>
    {/if}
    {#if $preferences.safeView || rendered.trackers > 0}
      <p class="body-notes">
        {#if $preferences.safeView}
          <span>{simplified ? 'Simplified view' : 'Original formatting'}</span>
          <button type="button" class="link-btn" onclick={() => (original = !original)}>{simplified ? 'Show Original Formatting' : 'Show Simplified View'}</button>
        {/if}
        {#if rendered.trackers > 0}<span>{rendered.trackers} tracker{rendered.trackers === 1 ? '' : 's'} blocked</span>{/if}
      </p>
    {/if}
    <div class="html-body" class:simplified data-testid="thread-html">{@html html}</div>
  {:else if message.body}
    <div class="plain-body">{#each segments as seg, i (i)}{#if seg.href}<a href={seg.href} target="_blank" rel="noopener noreferrer">{seg.text}</a>{:else}{seg.text}{/if}{/each}</div>
  {:else}
    <p class="thread-meta">This message has no visible content.</p>
  {/if}
  {#if files.length}
    <div class="thread-actions">
      {#each files as att, i (i)}
        <button type="button" disabled={downloading} onclick={() => void download(att)}><Icon name="download" /> {att.filename}</button>
      {/each}
    </div>
  {/if}
  {#if elsewhere}<p class="thread-meta">This message has more parts (protected files or an invitation). Open it in {message.folder} to see them.</p>{/if}
  {#if downloadError}<p class="thread-meta failed" role="alert">{downloadError}</p>{/if}
</div>

<style>
  .thread-body { padding: 8px 12px 12px; border-top: 1px solid var(--color-border); }
  .thread-meta { margin: 0 0 8px; font-size: 12px; color: var(--color-text-secondary); overflow-wrap: anywhere; }
  .thread-meta.failed { color: var(--color-danger); }
  .thread-actions { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 8px; }
  .thread-actions button { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; font-size: 13px; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text); cursor: pointer; }
  .thread-actions button:hover { background: var(--color-hover); }
</style>
