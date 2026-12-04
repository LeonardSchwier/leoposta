<script lang="ts">
  import { store, getState, selectMessage } from '../store'
  import { startReply } from '../lib/reply'
  import { sanitizeHtml, hasRemoteImages } from '../lib/sanitizeHtml'
  import { MailAPI } from '../api'
  import { downloadAttachment, saveBlob } from '../lib/attachmentDownload'
  import { attachmentPreviewKind } from '../lib/attachments'
  import { fetchDecryptedAttachment, fetchDecryptedInfo, type DecryptedInfo, type DecryptedPart } from '../lib/encryptedAttachment'
  import { pgpUnlock } from '../lib/pgp'
  import GnupgConsent from './GnupgConsent.svelte'
  import PgpUnlock from './PgpUnlock.svelte'
  import PdfPreview from './PdfPreview.svelte'
  import { linkify } from '../lib/linkify'

  import { hasFlag as messageHasFlag, isSpecialFolder, type MessageAction } from '../lib/messageActions'

  // Every toolbar action names the message shown here (lib/messageActions.ts).
  let {
    onAction,
    onMoveRequest,
    onEditDraft,
    onReply: propReply,
    onGone
  }: {
    onAction?: (id: string, action: MessageAction) => void
    onMoveRequest?: (id: string) => void
    /** Set while the Drafts mailbox is open: reopen this draft in Compose. */
    onEditDraft?: (id: string) => void
    onReply?: () => void
    /** The message was deleted on the server (a 404): drop the row + toast. */
    onGone?: (id: string) => void
  } = $props()

  // Per-message opt-in; not persisted.
  let imagesLoadedFor = $state<string | null>(null)

  // Sanitizing a large mail is costly: do it once per body, not on every store
  // update (the template re-runs whenever anything in the store changes).
  const current = $derived($store.messages.find(m => m.id === $store.selectedMessageId))
  const currentHtml = $derived(current?.bodyHtml || '')
  const allowRemote = $derived(!!current && imagesLoadedFor === current.id)
  const safeHtml = $derived(currentHtml ? sanitizeHtml(currentHtml, { allowRemoteImages: allowRemote }) : '')
  const remoteBlocked = $derived(!!currentHtml && !allowRemote && hasRemoteImages(currentHtml))
  const plainSegments = $derived(current && !currentHtml && current.body ? linkify(current.body) : [])
  // An S/MIME message body is one application/pkcs7-mime part; it cannot be shown.
  const smime = $derived((current?.attachments || []).some(a => /^application\/(x-)?pkcs7-mime$/i.test(a.contentType) || /\.p7m$/i.test(a.filename)))
  const files = $derived((current?.attachments || []).filter(a => !a.inline))

  function formatFullDate(dateStr: string) {
    return new Date(dateStr).toLocaleString()
  }

  function getCurrentMessage() {
    const s = getState()
    return s.messages.find(m => m.id === s.selectedMessageId)
  }

  function handleReply() {
    const msg = getCurrentMessage()
    if (!msg) return
    if (propReply) { propReply(); return }
    void startReply(msg, 'reply')
  }

  function handleReplyAll() {
    const msg = getCurrentMessage()
    if (!msg) return
    void startReply(msg, 'replyAll')
  }

  function handleForward() {
    const msg = getCurrentMessage()
    if (!msg) return
    void startReply(msg, 'forward')
  }

  const inJunk = $derived(isSpecialFolder($store.folders, $store.activeFolder, '\\Junk', 'Junk'))
  const inArchive = $derived(isSpecialFolder($store.folders, $store.activeFolder, '\\Archive', 'Archive'))

  function act(action: MessageAction) {
    const msg = getCurrentMessage()
    if (msg) onAction?.(msg.id, action)
  }

  // Delete, Archive and Junk open the next message; the second click of a
  // double click would then act on that one. Only a new single click acts.
  function actOnce(e: MouseEvent, action: MessageAction) {
    if (e.detail > 1) return
    act(action)
  }

  // The last failed download, keyed by message so it does not follow the user
  // to the next message.
  let attachmentError = $state<{ messageId: string; text: string } | null>(null)
  let downloadingId = $state<string | null>(null)

  async function handleDownloadAttachment(att: { id?: string; filename?: string }) {
    const msg = getCurrentMessage()
    if (!msg || !att.id || downloadingId) return
    attachmentError = null
    downloadingId = att.id
    try {
      await downloadAttachment(
        () => MailAPI.attachment(msg.id, att.id as string, msg.folder || getState().activeFolder),
        att.filename || 'attachment'
      )
    } catch (e) {
      attachmentError = { messageId: msg.id, text: e instanceof Error ? e.message : String(e) }
    } finally {
      downloadingId = null
    }
  }

  // Inline preview: PDFs drawn by PDF.js (PdfPreview; the CSP has no frames),
  // images in an <img> from a blob: URL, text in a <pre>. Bytes are fetched
  // with the authenticated request helper, so the token never appears in a URL. Anything not previewable
  // falls back to a download. An encrypted attachment (.asc/.gpg/.pgp) is
  // decrypted by the server with the account's key and previewed the same
  // way; while that key is locked the preview asks for its passphrase.
  interface PreviewState {
    att: { id?: string; filename?: string; size?: number; contentType?: string; encrypted?: boolean }
    /** The message the preview belongs to; another selection closes it. */
    messageId: string
    /** Shown name: the decrypted file's name for an encrypted attachment. */
    title: string
    kind: 'pdf' | 'image' | 'text' | null
    url: string
    text: string | null
    error: string | null
    /** The bytes shown (decrypted for an encrypted attachment); the preview's
     * Download saves them for an encrypted attachment. */
    blob: Blob | null
    loading: boolean
    locked: boolean
    /** Only GnuPG on this computer can open it, and the owner was not asked yet: its key IDs. */
    gnupgAsk: string[] | null
    /** A decrypted file: its signature and the attachments of the message it holds. */
    info: DecryptedInfo | null
  }
  let preview = $state<PreviewState | null>(null)
  let previewObjectUrl = $state<string | null>(null)
  let unlockPassphrase = $state('')
  let unlockBusy = $state(false)
  let unlockError = $state('')

  async function openAttachment(att: any) {
    if (att.encrypted && att.id) {
      await openEncrypted(att)
      return
    }
    const kind = attachmentPreviewKind(att)
    if (!kind || !att.id) {
      await handleDownloadAttachment(att)
      return
    }
    const msg = getCurrentMessage()
    if (!msg || preview) return
    attachmentError = null
    // The preview exists from the first click on, so a second click while the
    // bytes load does nothing (one fetch, one blob URL).
    preview = { att, messageId: msg.id, title: att.filename, kind, url: '', text: null, error: null, blob: null, loading: true, locked: false, gnupgAsk: null, info: null }
    const p = preview
    try {
      const res = await MailAPI.attachment(msg.id, att.id as string, msg.folder || getState().activeFolder)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      if (kind === 'text') {
        const t = await res.text()
        if (preview !== p) return
        p.text = t.slice(0, 500_000)
      } else {
        const blob = await res.blob()
        if (preview !== p) return
        p.blob = blob
        if (kind === 'image') {
          previewObjectUrl = URL.createObjectURL(blob)
          p.url = previewObjectUrl
        }
      }
      p.loading = false
    } catch (e) {
      if (preview !== p) return
      closePreview()
      attachmentError = { messageId: msg.id, text: e instanceof Error ? e.message : String(e) }
    }
  }

  async function openEncrypted(att: PreviewState['att']) {
    const msg = getCurrentMessage()
    if (!msg || preview) return
    attachmentError = null
    unlockPassphrase = ''
    unlockError = ''
    preview = { att, messageId: msg.id, title: att.filename || 'attachment', kind: null, url: '', text: null, error: null, blob: null, loading: true, locked: false, gnupgAsk: null, info: null }
    await decryptIntoPreview()
  }

  /** Fetch the open encrypted attachment decrypted and show it: first what
   * it is (name, type, signature, inner attachments), then its bytes. A
   * preview that was closed or replaced meanwhile is left alone. */
  async function decryptIntoPreview() {
    const p = preview
    if (!p || !p.att.id) return
    const attId = p.att.id
    const msg = getState().messages.find(m => m.id === p.messageId)
    const folder = msg?.folder || getState().activeFolder
    p.loading = true
    p.error = null
    const fail = (r: { reason: string, message: string, keyIds?: string[] }) => {
      p.loading = false
      p.locked = r.reason === 'locked'
      p.gnupgAsk = r.reason === 'gnupg' ? (r.keyIds || []) : null
      p.error = p.locked || p.gnupgAsk ? null : r.message
    }
    const i = await fetchDecryptedInfo(() => MailAPI.decryptedAttachmentInfo(p.messageId, attId, folder))
    if (preview !== p) return
    if (!i.ok) return fail(i)
    const r = await fetchDecryptedAttachment(() => MailAPI.decryptedAttachment(p.messageId, attId, folder), p.att.filename || 'attachment')
    if (preview !== p) return
    if (!r.ok) return fail(r)
    const kind = attachmentPreviewKind({ filename: i.info.filename, contentType: i.info.contentType })
    p.loading = false
    p.locked = false
    p.info = i.info
    p.title = i.info.filename
    p.blob = r.blob
    p.kind = kind
    if (kind === 'text') {
      const t = await r.blob.text()
      if (preview !== p) return
      p.text = t.slice(0, 500_000)
    } else if (kind === 'image') {
      previewObjectUrl = URL.createObjectURL(r.blob)
      p.url = previewObjectUrl
    }
  }

  // An attachment of the message inside a decrypted file: saved decrypted.
  let partBusy = $state<string | null>(null)
  let partError = $state('')
  async function downloadPart(part: DecryptedPart) {
    const p = preview
    if (!p || !p.att.id || partBusy) return
    const msg = getState().messages.find(m => m.id === p.messageId)
    partBusy = part.id
    partError = ''
    try {
      const r = await fetchDecryptedAttachment(() => MailAPI.decryptedAttachment(p.messageId, p.att.id as string, msg?.folder || getState().activeFolder, part.id), part.filename)
      if (preview !== p) return
      if (r.ok) saveBlob(r.blob, part.filename)
      else partError = r.message
    } finally {
      partBusy = null
    }
  }

  function signatureText(info: DecryptedInfo): string {
    if (info.verified === true) return '✓ signature verified'
    if (info.verified === false) return '✕ signature invalid'
    return 'Signed, unknown key'
  }

  async function unlockAndDecrypt(e: Event) {
    e.preventDefault()
    if (unlockBusy || !preview) return
    unlockBusy = true
    unlockError = ''
    try {
      await pgpUnlock(unlockPassphrase)
      unlockPassphrase = ''
      await decryptIntoPreview()
    } catch (err) {
      unlockError = err instanceof Error ? err.message : String(err)
    } finally {
      unlockBusy = false
    }
  }

  function downloadFromPreview() {
    const p = preview
    if (!p) return
    if (p.att.encrypted && p.blob) saveBlob(p.blob, p.title)
    else void handleDownloadAttachment(p.att)
  }

  function closePreview() {
    preview = null
    partError = ''
    unlockPassphrase = ''
    unlockError = ''
    if (previewObjectUrl) {
      URL.revokeObjectURL(previewObjectUrl)
      previewObjectUrl = null
    }
  }

  // The preview belongs to one message: selecting another one closes it.
  $effect(() => {
    if (preview && $store.selectedMessageId !== preview.messageId) closePreview()
  })

  function attachmentIcon(att: any): string {
    if (att.encrypted) return '🔐'
    const kind = attachmentPreviewKind(att)
    if (kind === 'pdf') return '📕'
    if (kind === 'image') return '🖼️'
    if (kind === 'text') return '📃'
    return '📎'
  }

  // Close the preview on Escape without also clearing the message selection
  // (capture phase runs before App's window keydown listener).
  $effect(() => {
    if (!preview) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        closePreview()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  function formatSize(bytes: number) {
    if (typeof bytes !== 'number' || !isFinite(bytes)) return ''
    if (bytes < 1024) return bytes + ' B'
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
  }

  // A link in a message must never replace the app itself: in the desktop
  // window there is no address bar or back button, so the linked page could
  // pose as Leoposta. Web and mail links open outside the app instead.
  function handleContentClick(e: MouseEvent) {
    const link = (e.target as Element | null)?.closest?.('a[href]')
    if (!link || !(e.currentTarget as Element).contains(link)) return
    e.preventDefault()
    const href = (link.getAttribute('href') || '').trim()
    if (/^(?:https?:|mailto:)/i.test(href)) window.open(href, '_blank', 'noopener,noreferrer')
  }

  function hasFlag(flags: string[], flag: string) {
    return flags.includes('\\' + flag) || flags.includes(flag)
  }
</script>

{#if $store.selectedMessageId}
  {@const msg = $store.messages.find(m => m.id === $store.selectedMessageId)}
  {#if msg}
    <div class="message-view">
    <div class="view-header">
      <div class="header-actions">
        <button class="action-btn icon" class:starred={hasFlag(msg.flags || [], 'Flagged')} onclick={() => act(hasFlag(msg.flags || [], 'Flagged') ? 'unstar' : 'star')} title={hasFlag(msg.flags || [], 'Flagged') ? 'Unstar (s)' : 'Star (s)'} aria-label={hasFlag(msg.flags || [], 'Flagged') ? 'Unstar' : 'Star'} aria-pressed={hasFlag(msg.flags || [], 'Flagged') ? 'true' : 'false'}>
          {#if hasFlag(msg.flags || [], 'Flagged')}⭐{:else}☆{/if}
        </button>
        {#if onEditDraft}
          <button class="action-btn" onclick={() => onEditDraft?.(msg.id)} title="Edit draft" aria-label="Edit draft">✎ Edit draft</button>
        {/if}
        <button class="action-btn" onclick={handleReply} title="Reply" aria-label="Reply">↩ Reply</button>
        <button class="action-btn" onclick={handleReplyAll} title="Reply all" aria-label="Reply all">↩↩ Reply all</button>
        <button class="action-btn" onclick={handleForward} title="Forward" aria-label="Forward">↪ Forward</button>
        {#if messageHasFlag(msg, '\\Seen')}
          <button class="action-btn icon" onclick={() => act('unread')} title="Mark as unread (u)" aria-label="Mark as unread">●</button>
        {:else}
          <button class="action-btn icon" onclick={() => act('read')} title="Mark as read (u)" aria-label="Mark as read">○</button>
        {/if}
        <button class="action-btn icon" onclick={() => onMoveRequest?.(msg.id)} title="Move to folder (v)" aria-label="Move to folder">📁</button>
        {#if inJunk}
          <button class="action-btn icon" onclick={(e) => actOnce(e, 'notJunk')} title="Not junk" aria-label="Not junk">📥</button>
        {:else}
          <button class="action-btn icon" onclick={(e) => actOnce(e, 'junk')} title="Mark as junk" aria-label="Mark as junk">🚫</button>
        {/if}
        {#if !inArchive}
          <button class="action-btn icon" onclick={(e) => actOnce(e, 'archive')} title="Archive (a)" aria-label="Archive">📦</button>
        {/if}
        <button class="action-btn icon danger" onclick={(e) => actOnce(e, 'delete')} title="Delete (d)" aria-label="Delete">🗑</button>
      </div>
      <div class="header-left">
        <button class="back-btn" aria-label="Back to message list" onclick={() => selectMessage(null)}>←</button>
        <div class="subject-area">
          <h2 class="message-subject">{msg.subject || '(no subject)'}</h2>
          <div class="message-meta">
            <span class="sender">From: {msg.from || msg.fromAddress || '(no sender)'}{#if msg.fromAddress && msg.from && msg.from !== msg.fromAddress} &lt;{msg.fromAddress}&gt;{/if}</span>
            <span class="recipient">To: {msg.to?.join(', ')}</span>
            <span class="date">{formatFullDate(msg.date || '')}</span>
          </div>
        </div>
      </div>
    </div>

      <!-- Clicks are delegated from links inside sender HTML; keyboard activation of a link also fires click. -->
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div class="message-content" onclick={handleContentClick}>
        {#if msg.pgp && msg.pgp.encrypted}
          <div class="pgp-banner" class:pgp-banner-decrypted={!!msg.pgp.decrypted}>
            <div class="pgp-banner-row">
              <span class="pgp-ico">🔐</span>
              {#if msg.pgp.decrypted}
                <span class="pgp-title">Encrypted message — <b>decrypted</b> below{#if msg.pgp.via === 'gnupg'}{' '}<span class="pgp-via">by GnuPG</span>{/if}</span>
              {:else}
                <span class="pgp-title">Encrypted message — <b>cannot decrypt</b></span>
              {/if}
              {#if msg.pgp.signed}
                <span class="pgp-chip" class:verified={!!msg.pgp.verified}>
                  {#if msg.pgp.verified === true}✓ signature verified
                  {:else if msg.pgp.verified === false}✕ signature invalid
                  {:else}signed (not verified){/if}
                </span>
              {/if}
            </div>
            <PgpUnlock {msg} {onGone} />
            {#if !msg.pgp.decrypted}
              {#if msg.pgp.armored}
                <details class="pgp-armor">
                  <summary>Raw armored message</summary>
                  <pre>{msg.pgp.armored}</pre>
                </details>
              {/if}
            {/if}
          </div>
        {:else if msg.pgp && msg.pgp.signed}
          <!-- Signed, not encrypted (RFC 3156 multipart/signed or clearsigned). -->
          <div class="pgp-banner" class:pgp-banner-decrypted={msg.pgp.verified === true} data-testid="pgp-signed">
            <div class="pgp-banner-row">
              <span class="pgp-ico">🔏</span>
              <span class="pgp-title">Signed message</span>
              <span class="pgp-chip" class:verified={!!msg.pgp.verified}>
                {#if msg.pgp.verified === true}✓ signature verified
                {:else if msg.pgp.verified === false}✕ signature invalid
                {:else}signed (not verified: the signer's public key is unknown){/if}
              </span>
            </div>
          </div>
        {/if}

        {#if msg.loadError}
          <p class="load-error" role="alert">{msg.loadError}</p>
        {:else if msg.bodyHtml}
          {#if remoteBlocked}
            <div class="remote-images-banner">
              Remote images blocked
              <button type="button" onclick={() => (imagesLoadedFor = msg.id)}>Load images</button>
            </div>
          {/if}
          <div class="html-body">{@html safeHtml}</div>
        {:else if msg.body}
          <div class="plain-body">{#each plainSegments as seg, i (i)}{#if seg.href}<a href={seg.href} target="_blank" rel="noopener noreferrer">{seg.text}</a>{:else}{seg.text}{/if}{/each}</div>
        {:else if smime}
          <p class="empty-body">This message is S/MIME encrypted or signed in a form Leoposta cannot open. The protected part is attached below as {(msg.attachments || []).find(a => /p7m$/i.test(a.filename))?.filename || 'smime.p7m'}.</p>
        {:else if msg.pgp?.encrypted && !msg.pgp?.decrypted}
          <!-- Locked or undecryptable PGP: the banner above says why; no "empty" notice. -->
        {:else if !msg.bodyLoaded}
          <p class="loading-body" aria-busy="true">Loading…</p>
        {:else}
          <p class="empty-body">This message has no visible content.</p>
        {/if}
      </div>

      {#if files.length > 0}
        <div class="attachments">
          <h3>📎 {files.length} Attachment{files.length !== 1 ? 's' : ''}</h3>
          <div class="attachment-list">
            {#each files as att, i (i)}
              <div class="attachment-item">
                <button
                  class="att-main"
                  disabled={!att.id || downloadingId !== null}
                  title={att.id
                    ? (att.encrypted ? `Decrypt and preview ${att.filename}` : attachmentPreviewKind(att) ? `Preview ${att.filename}` : `Download ${att.filename}`)
                    : 'Download is not available for this attachment yet'}
                  onclick={() => void openAttachment(att)}
                >
                  <span class="att-icon">{attachmentIcon(att)}</span>
                  <div class="att-info">
                    <span class="att-name">{att.filename}</span>
                    <span class="att-size">{formatSize(att.size)}</span>
                  </div>
                  {#if att.id && (att.encrypted || attachmentPreviewKind(att))}
                    <span class="att-preview-hint">👁</span>
                  {/if}
                </button>
                <button
                  class="att-download"
                  disabled={!att.id || downloadingId !== null}
                  title={`Download ${att.filename}`}
                  aria-label={`Download ${att.filename}`}
                  onclick={() => void handleDownloadAttachment(att)}
                >⬇</button>
              </div>
            {/each}
          </div>
          {#if attachmentError && attachmentError.messageId === msg.id}
            <p class="att-error" role="alert">{attachmentError.text}</p>
          {/if}
        </div>
      {/if}
    </div>
  {:else}
    <div class="no-message">
      <div class="empty-icon">📭</div>
      <p>This message is no longer in this folder.</p>
    </div>
  {/if}
{:else}
  <div class="no-message">
    <div class="empty-icon">📧</div>
    <p>Select a message to view</p>
  </div>
{/if}

{#if preview}
  <div class="preview-backdrop lp-backdrop" onclick={closePreview} role="dialog" aria-modal="true" aria-label={`Preview ${preview.title}`}>
    <div class="preview-modal lp-dialog" onclick={(e) => e.stopPropagation()}>
      <div class="preview-header">
        <span class="att-icon">{attachmentIcon(preview.att)}</span>
        <span class="preview-title">{preview.title}</span>
        {#if preview.info?.signed}
          <span class="pgp-chip" class:verified={preview.info.verified === true} data-testid="preview-signature" title={preview.info.signer ? `Key ID ${preview.info.signer}` : ''}>{signatureText(preview.info)}</span>
        {/if}
        <span class="preview-size">{formatSize(preview.blob ? preview.blob.size : preview.att.size || 0)}</span>
        {#if !preview.att.encrypted || preview.blob}
          <button class="preview-btn" onclick={downloadFromPreview} title="Download" aria-label="Download">⬇ Download</button>
        {/if}
        <button class="preview-btn" onclick={closePreview} title="Close (Esc)" aria-label="Close preview">✕</button>
      </div>
      <div class="preview-body">
        {#if preview.gnupgAsk}
          <div class="preview-unlock"><GnupgConsent mode="message" keyIds={preview.gnupgAsk} onDecided={async () => { if (preview) { preview.gnupgAsk = null; await decryptIntoPreview() } }} /></div>
        {:else if preview.locked}
          <form class="preview-unlock" onsubmit={unlockAndDecrypt}>
            <label for="preview-pass">Your private key is locked. Enter its passphrase to open this file.</label>
            <div class="preview-unlock-row">
              <!-- svelte-ignore a11y_autofocus -->
              <input id="preview-pass" type="password" autocomplete="off" autofocus bind:value={unlockPassphrase} placeholder="Key passphrase" disabled={unlockBusy} />
              <button type="submit" class="preview-btn" disabled={unlockBusy || !unlockPassphrase}>{unlockBusy ? 'Unlocking…' : 'Unlock'}</button>
            </div>
            {#if unlockError}<p class="preview-note" role="alert">{unlockError}</p>{/if}
          </form>
        {:else if preview.loading}
          <p class="preview-note" aria-busy="true">{preview.att.encrypted ? 'Decrypting…' : 'Loading…'}</p>
        {:else if preview.error}
          <p class="preview-note" role="alert">{preview.att.encrypted ? preview.error : `Preview failed: ${preview.error}`}</p>
        {:else if preview.kind === 'pdf' && preview.blob}
          <PdfPreview data={preview.blob} title={preview.title} />
        {:else if preview.kind === 'image'}
          <img src={preview.url} alt={preview.title} class="preview-image" />
        {:else if preview.kind === 'text'}
          {#if preview.text === null}
            <p class="preview-note">Loading…</p>
          {:else}
            <pre class="preview-text">{preview.text}</pre>
          {/if}
        {:else}
          <p class="preview-note">No preview for this file type. Use Download to save the decrypted file.</p>
        {/if}
      </div>
      {#if preview.info && preview.info.parts.length > 0 && !preview.loading}
        <div class="preview-parts" aria-label="Attachments in the decrypted message">
          {#each preview.info.parts as part (part.id)}
            <button class="preview-btn" onclick={() => preview?.info && void downloadPart(part)} disabled={partBusy !== null} title={`Download ${part.filename}`}>⬇ {part.filename} <span class="preview-size">{formatSize(part.size)}</span></button>
          {/each}
          {#if partError}<p class="preview-note" role="alert">{partError}</p>{/if}
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .preview-parts { display: flex; flex-wrap: wrap; gap: 8px; padding: 10px 14px; border-top: 1px solid var(--color-border); }
  .preview-unlock { display: flex; flex-direction: column; gap: 8px; padding: 16px; }
  .preview-unlock label { font-size: 13px; color: var(--color-text); }
  .preview-unlock-row { display: flex; gap: 8px; }
  .preview-unlock-row input { flex: 1; max-width: 320px; padding: 6px 10px; font-size: 13px; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-bg); color: var(--color-text); }
  .message-view { display: flex; flex-direction: column; height: 100%; overflow: hidden; flex: 1; }
  .view-header { display: flex; flex-direction: column; gap: 12px; padding: 16px 24px; border-bottom: 1px solid var(--color-border); }
  .header-left { display: flex; align-items: flex-start; gap: 16px; min-width: 0; }
  .back-btn { display: flex; align-items: center; justify-content: center; min-width: 44px; min-height: 44px; padding: 0; background: transparent; border: 1px solid var(--color-border); border-radius: var(--radius-sm); font-size: 18px; color: var(--color-text); cursor: pointer; transition: all var(--transition); flex-shrink: 0; box-sizing: border-box; }
  .back-btn:hover { background: var(--color-hover); }
  .subject-area { flex: 1; min-width: 0; }
  .message-subject { font-size: 18px; font-weight: 600; color: var(--color-text); margin-bottom: 8px; word-break: break-word; }
  .message-meta { display: flex; flex-direction: column; gap: 4px; }
  .message-meta span { font-size: 13px; color: var(--color-text-secondary); }
  .header-actions { display: flex; gap: 8px; overflow-x: auto; flex-shrink: 0; }
  .action-btn { display: flex; align-items: center; gap: 4px; min-height: 44px; padding: 8px 12px; background: transparent; border: 1px solid var(--color-border); border-radius: var(--radius-sm); font-size: 13px; color: var(--color-text); cursor: pointer; transition: all var(--transition); white-space: nowrap; box-sizing: border-box; }
  .action-btn:hover { background: var(--color-hover); }
  .action-btn.starred { background: var(--color-selected); border-color: var(--color-star); }
  .action-btn.danger:hover { background: var(--danger-bg); border-color: var(--color-danger); color: var(--color-danger); }
  /* contain: paint makes this pane the containing block of position:fixed/absolute
     sender content and clips it, so a message cannot overlay the app (UI redress). */
  .message-content { flex: 1; overflow-y: auto; padding: 24px; font-size: 14px; line-height: 1.7; color: var(--color-text); contain: paint; isolation: isolate; }
  /* The mail's HTML is a guest: its own box is clipped as well (layout +
     paint containment), so a mail cannot overlay the headers or toolbar. */
  .html-body { position: relative; contain: layout paint; isolation: isolate; overflow-wrap: anywhere; }
  /* The mail body is {@html}: its elements carry no Svelte scope class, so
     these must be :global (scoped, they matched nothing). */
  .message-content :global(img) { max-width: 100%; height: auto; }
  .message-content :global(a) { color: var(--color-accent); text-decoration: underline; }
  .message-content :global(pre) { background: var(--color-bg); border: 1px solid var(--color-border); border-radius: var(--radius-sm); padding: 12px; overflow-x: auto; font-size: 13px; }
  .plain-body { white-space: pre-wrap; word-wrap: break-word; }
  .load-error { color: var(--color-danger); padding: 24px; text-align: center; }
  /* Shown only if the body takes longer than 250 ms: a fast open never flashes "Loading…". */
  .loading-body { color: var(--color-text-secondary); padding: 40px; text-align: center; animation: fade-in var(--motion-dialog) var(--ease-out) 250ms both; }
  .empty-body { color: var(--color-text-secondary); font-style: italic; padding: 40px; text-align: center; }

  /* ---- PGP banner ---- */
  .pgp-banner {
    margin-bottom: 16px;
    padding: 12px 14px;
    border: 1px solid var(--color-border);
    border-left: 4px solid var(--color-star);
    background: var(--accent-soft);
    border-radius: var(--radius-sm);
    font-size: 13px;
    line-height: 1.5;
    color: var(--color-text);
  }
  .pgp-banner.pgp-banner-decrypted { border-left-color: var(--color-success); background: var(--accent-soft); }
  .pgp-banner-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .pgp-ico { font-size: 18px; }
  .pgp-title { font-weight: 600; }
  .pgp-via { font-weight: 400; font-size: 12px; color: var(--color-text-secondary); }
  .pgp-title b { color: var(--color-star); }
  .pgp-banner.pgp-banner-decrypted .pgp-title b { color: var(--color-success); }
  .pgp-chip {
    font-size: 11px;
    padding: 2px 8px;
    border-radius: 999px;
    background: rgba(0,0,0,.05);
    color: var(--color-text-secondary);
  }
  .pgp-chip.verified { background: var(--accent-soft); color: var(--color-success); }
  .pgp-chip:not(.verified) { background: var(--accent-soft); color: var(--color-star); }
  .pgp-armor { margin: 8px 0 0 26px; }
  .pgp-armor summary { cursor: pointer; font-size: 12px; color: var(--color-text-secondary); }
  .pgp-armor pre {
    max-height: 240px; overflow: auto; margin-top: 6px;
    background: var(--code-bg); color: var(--code-fg); padding: 10px 12px; border-radius: 6px;
    font-size: 11px; line-height: 1.4; white-space: pre-wrap; word-break: break-word;
  }
  .attachments { padding: 16px 24px; border-top: 1px solid var(--color-border); background: var(--color-bg); }
  .attachments h3 { font-size: 13px; font-weight: 600; color: var(--color-text-secondary); margin-bottom: 12px; }
  .attachment-list { display: flex; flex-direction: column; gap: 8px; }
  .attachment-item { display: flex; align-items: stretch; gap: 4px; background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-sm); transition: all var(--transition); }
  .attachment-item:hover { border-color: var(--color-accent); background: var(--color-hover); }
  .att-main { flex: 1; display: flex; align-items: center; gap: 10px; padding: 10px 14px; background: transparent; border: none; cursor: pointer; text-align: left; min-width: 0; color: var(--color-text); }
  .att-main:disabled { opacity: 0.6; cursor: not-allowed; }
  .att-preview-hint { font-size: 14px; color: var(--color-text-secondary); flex-shrink: 0; }
  .att-error { margin-top: 10px; font-size: 13px; color: var(--color-danger); }
  .att-icon { font-size: 20px; }
  .att-info { display: flex; flex-direction: column; min-width: 0; flex: 1; }
  .att-name { font-size: 13px; font-weight: 500; color: var(--color-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .att-size { font-size: 12px; color: var(--color-text-secondary); }
  .att-download { background: transparent; border: none; cursor: pointer; font-size: 16px; color: var(--color-accent); flex-shrink: 0; padding: 0 12px; }
  .att-download:disabled { opacity: 0.6; cursor: not-allowed; }
  .preview-backdrop { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.55); z-index: 10000; display: flex; align-items: center; justify-content: center; padding: 32px; }
  .preview-modal { background: var(--color-bg); border: 1px solid var(--color-border); border-radius: 12px; width: min(960px, 94vw); height: min(82vh, 900px); display: flex; flex-direction: column; overflow: hidden; box-shadow: 0 20px 60px rgba(0, 0, 0, 0.35); }
  .preview-header { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-bottom: 1px solid var(--color-border); }
  .preview-title { font-weight: 600; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
  .preview-size { color: var(--color-text-secondary); font-size: 12px; }
  .preview-btn { background: var(--color-surface); border: 1px solid var(--color-border); border-radius: 6px; padding: 5px 10px; font-size: 13px; cursor: pointer; color: var(--color-text); }
  .preview-btn:hover { background: var(--color-hover); }
  .preview-body { flex: 1; overflow: auto; background: var(--color-bg-secondary); display: flex; }
  .preview-image { margin: auto; max-width: 100%; max-height: 100%; object-fit: contain; }
  .preview-text { margin: 0; padding: 16px; font-family: ui-monospace, monospace; font-size: 12px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; flex: 1; color: var(--color-text); }
  .preview-note { margin: auto; padding: 16px; color: var(--color-text-secondary); font-size: 13px; }
  .no-message { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; color: var(--color-text-secondary); }
  .empty-icon { font-size: 48px; }
  @media (max-width: 768px) {
    .view-header { flex-wrap: wrap; padding: 12px; }
    .header-actions { width: 100%; overflow-x: auto; flex-wrap: nowrap; padding-bottom: 4px; }
    .message-subject { font-size: 16px; }
    .message-content { padding: 16px; }
    .attachments { padding: 12px; }
  }
  .remote-images-banner { padding: 6px 10px; margin-bottom: 8px; font-size: 13px; background: rgba(128,128,128,.15); border-radius: 6px; display: flex; gap: 8px; align-items: center; }
</style>
