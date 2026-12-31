<script lang="ts">
  import { writable } from 'svelte/store'
  import type { SnoozeDraft } from '../lib/snoozeTimes'
  import { onMount } from 'svelte'
  import { layout } from '../lib/layout'
  import HeaderBar from './HeaderBar.svelte'
  import { store, getState, selectMessage, type Attachment, type MailMessage } from '../store'
  import { focusOnMount, onWindowKey } from './attach'
  import StatusPage from './StatusPage.svelte'
  import Icon from './Icon.svelte'
  import type { IconName } from '../lib/icons'
  import ContextMenu from './ContextMenu.svelte'
  import HeadersDialog from './HeadersDialog.svelte'
  import SnoozeControl from './SnoozeControl.svelte'
  import SnoozedBanner from './SnoozedBanner.svelte'
  import { isSnoozedFolder } from '../lib/snoozeTimes'
  import AddContactDialog from './AddContactDialog.svelte'
  import { peopleOf, type Person } from '../lib/messagePeople'
  import Banner from './Banner.svelte'
  import InvitationCard from './InvitationCard.svelte'
  import FoundEvents from './FoundEvents.svelte'
  import { offeredEvents } from '../lib/mailEvents'
  import { unsubscribeFor, type Unsubscribe } from '../lib/unsubscribe'
  import { openInCompose } from '../lib/reopenInCompose'
  import { parseMailto } from '../lib/mailto'
  import { startReply } from '../lib/reply'
  import { sanitizeMail } from '../lib/sanitizeHtml'
  import { safeView } from '../lib/safeView'
  import { preferences } from '../lib/preferences'
  import { formatDateTime, localeFor } from '../lib/dateFormat'
  import { senderCheck } from '../lib/authCheck'
  import Conversation from './Conversation.svelte'
  import { analyzeLink, cleanUrl, isWebUrl, type LinkAnalysis } from '../lib/cleanUrl'
  import LinkDialog from './LinkDialog.svelte'
  import { MailAPI } from '../api'
  import { downloadAttachment, fileSaver, type Saved } from '../lib/attachmentDownload'
  import { desktopSaveDeps } from '../lib/saveRequest'
  import { attachmentPreviewKind } from '../lib/attachments'
  import { fetchDecryptedAttachment, fetchDecryptedInfo, type DecryptedInfo, type DecryptedPart } from '../lib/encryptedAttachment'
  import { pgpUnlock, signatureVerdict } from '../lib/pgp'
  import { certificateChangeText, imagesStayBlocked, isUnsigned, NOT_SIGNED } from '../lib/smime'
  import GnupgConsent from './GnupgConsent.svelte'
  import PgpUnlock from './PgpUnlock.svelte'
  import PdfPreview from './PdfPreview.svelte'
  import { linkify } from '../lib/linkify'
  import { linkPreview } from '../lib/linkPreview'

  import { ownerOf, sameOwner } from '../lib/mailRef'
  import { hasFlag as messageHasFlag, isSpecialFolder, type MessageAction } from '../lib/messageActions'

  let {
    onAction,
    onMoveRequest,
    onEditDraft,
    onReply: propReply,
    onGone,
    onSaved = undefined,
    onSnoozed,
    onWoken,
    onProblem, startControls = false }: {
    onAction?: (id: string, action: MessageAction) => void
    onMoveRequest?: (id: string) => void
    onEditDraft?: (id: string) => void
    onReply?: () => void
    onGone?: (id: string) => void
    onSnoozed?: (id: string, until: string, moved: boolean, folder: string, scope: string | null) => void
    onWoken?: (id: string, folder: string, scope: string | null) => void
    onProblem?: (message: string) => void
    onSaved?: (file: { id: number, name: string, folder: string }) => void
    startControls?: boolean
  } = $props()

  let imagesLoadedFor = $state<string | null>(null)
  let originalFor = $state<string | null>(null)

  const current = $derived($store.messages.find(m => m.id === $store.selectedMessageId))
  const currentHtml = $derived(current?.bodyHtml || '')
  const signature = $derived(current?.pgp?.signed ? signatureVerdict(current.pgp, current.fromAddress) : null)
  const imagesLocked = $derived(imagesStayBlocked(current?.pgp, !!signature?.trusted))
  const certificateChange = $derived(certificateChangeText(current?.pgp, current?.fromAddress))
  const allowRemote = $derived(!!current && imagesLoadedFor === current.id && !imagesLocked)
  const rendered = $derived(currentHtml
    ? sanitizeMail(currentHtml, { allowRemoteImages: allowRemote, trackingProtection: $preferences.trackingProtection })
    : { html: '', trackers: 0 })
  const simplified = $derived(!!currentHtml && $preferences.safeView && !(current && originalFor === current.id))
  const safeHtml = $derived(simplified ? safeView(rendered.html) : rendered.html)
  const trackersBlocked = $derived(rendered.trackers)
  const remoteBlocked = $derived(!!currentHtml && !allowRemote && safeHtml.includes('data-remote-src'))
  let linkToOpen = $state<LinkAnalysis | null>(null)
  function openWeb(url: string) {
    if (!isWebUrl(url)) return
    window.open(url, '_blank', 'noopener,noreferrer')
  }
  const plainSegments = $derived(current && !currentHtml && current.body ? linkify(current.body) : [])
  const smime = $derived((current?.attachments || []).some(a => /^application\/(x-)?pkcs7-mime$/i.test(a.contentType) || /\.p7m$/i.test(a.filename)))
  const files = $derived((current?.attachments || []).filter(a => !a.inline && !a.outside))
  const outsideFiles = $derived((current?.attachments || []).filter(a => a.outside))

  function formatFullDate(dateStr: string) {
    return formatDateTime(new Date(dateStr), localeFor($preferences.dateLocale))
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

  function actOnce(e: MouseEvent, action: MessageAction) {
    if (e.detail > 1) return
    act(action)
  }

  const auth = $derived.by(() => {
    const m = $store.messages.find((x) => x.id === $store.selectedMessageId)
    if (!m || m.bodyLoaded === false || !$preferences.authWarnings) return { verified: '', warnings: [] as string[] }
    return senderCheck(m)
  })

  const found = $derived.by(() => {
    const m = $store.messages.find((x) => x.id === $store.selectedMessageId)
    if (!m || m.bodyLoaded === false || onEditDraft) return []
    return offeredEvents(m, isSpecialFolder($store.folders, m.folder || $store.activeFolder, '\\Junk', 'Junk'))
  })

  const unsub = $derived.by(() => {
    const m = $store.messages.find((x) => x.id === $store.selectedMessageId)
    return m && m.bodyLoaded !== false ? unsubscribeFor(m) : null
  })
  function unsubscribe(u: Unsubscribe) {
    if (u.url) {
      followWebLink(u.url, '')
      return
    }
    if (u.mailto) openInCompose({ to: [u.mailto.to], subject: u.mailto.subject || 'unsubscribe', body: u.mailto.body }, {})
  }
  const unsubTitle = (u: Unsubscribe) => (u.url ? `Open ${u.url}` : `Write an unsubscribe mail to ${u.mailto?.to ?? ''}`)

  const snoozeDraft = writable<SnoozeDraft | null>(null)
  onMount(() => store.subscribe((s) => snoozeDraft.update((d) => (d && d.key.endsWith(`/${s.selectedMessageId}`) ? d : null))))

  let moreAt = $state<{ x: number, y: number, anchor: number } | null>(null)
  let headersFor = $state<{ id: string, folder: string, subject: string } | null>(null)
  let contactFrom = $state<Person[] | null>(null)
  let snoozeVersion = $state(0)
  function snoozed(id: string, until: string, moved: boolean, folder: string, scope: string | null) {
    snoozeVersion++
    onSnoozed?.(id, until, moved, folder, scope)
  }
  function openMore(e: MouseEvent, msg: { id: string }) {
    e.stopPropagation()
    if (moreAt) { moreAt = null; return }
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    moreAt = { x: Math.max(6, r.right - 220), y: r.bottom + 8, anchor: r.left + r.width / 2 }
    moreFor = msg.id
  }
  let moreFor = $state<string | null>(null)
  const moreItems = $derived.by(() => {
    const msg = $store.messages.find((m) => m.id === moreFor)
    if (!msg) return []
    const seen = messageHasFlag(msg, '\\Seen')
    return [
      seen ? { label: 'Mark as Unread', accel: 'U', action: () => act('unread') } : { label: 'Mark as Read', accel: 'U', action: () => act('read') },
      ...(sameOwner($store.selectedIds.includes(msg.id) ? $store.selectedIds : [msg.id]) ? [{ label: 'Move to…', accel: 'V', action: () => onMoveRequest?.(msg.id) }] : []),
      { divider: true, label: '' },
      ...(peopleOf(msg).length ? [{ label: 'Add to Contacts…', action: () => { contactFrom = peopleOf(msg) } }] : []),
      { label: 'Show Headers', action: () => { headersFor = { id: msg.id, folder: $store.activeFolder, subject: msg.subject || '' } } },
    ]
  })

  let attachmentError = $state<{ messageId: string; text: string } | null>(null)
  function announce(saved: Saved) {
    if (saved.where === 'downloads') onSaved?.({ id: saved.id, name: saved.name, folder: saved.folder })
  }
  async function saveHere(blob: Blob, filename: string): Promise<string> {
    try {
      announce(await fileSaver(window, desktopSaveDeps)(blob, filename))
      return ''
    } catch (e) {
      return e instanceof Error ? e.message : String(e)
    }
  }
  let downloadingId = $state<string | null>(null)

  async function handleDownloadAttachment(att: { id?: string; filename?: string }) {
    const msg = getCurrentMessage()
    if (!msg || !att.id || downloadingId) return
    attachmentError = null
    downloadingId = att.id
    try {
      announce(await downloadAttachment(
        () => MailAPI.attachment(msg.id, att.id as string, msg.folder || getState().activeFolder),
        att.filename || 'attachment',
        fileSaver(window, desktopSaveDeps)
      ))
    } catch (e) {
      attachmentError = { messageId: msg.id, text: e instanceof Error ? e.message : String(e) }
    } finally {
      downloadingId = null
    }
  }

  interface PreviewState {
    att: { id?: string; filename?: string; size?: number; contentType?: string; encrypted?: boolean }
    messageId: string
    title: string
    kind: 'pdf' | 'image' | 'text' | null
    url: string
    text: string | null
    error: string | null
    blob: Blob | null
    loading: boolean
    locked: boolean
    gnupgAsk: string[] | null
    info: DecryptedInfo | null
  }
  let preview = $state<PreviewState | null>(null)
  const previewSignature = $derived(preview?.info?.signed ? signatureVerdict(preview.info, $store.messages.find(m => m.id === preview?.messageId)?.fromAddress) : null)
  let previewObjectUrl = $state<string | null>(null)
  let unlockPassphrase = $state('')
  let unlockBusy = $state(false)
  let unlockError = $state('')

  async function openAttachment(att: Attachment) {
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
      if (r.ok) partError = await saveHere(r.blob, part.filename)
      else partError = r.message
    } finally {
      partBusy = null
    }
  }

  async function unlockAndDecrypt(e: Event) {
    e.preventDefault()
    if (unlockBusy || !preview) return
    unlockBusy = true
    unlockError = ''
    try {
      await pgpUnlock(unlockPassphrase, ownerOf(preview.messageId))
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
    if (p.att.encrypted && p.blob) {
      const blob = p.blob
      void saveHere(blob, p.title).then((problem) => { if (problem) partError = problem })
    } else void handleDownloadAttachment(p.att)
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

  onMount(() => store.subscribe((s) => {
    if (preview && s.selectedMessageId !== preview.messageId) closePreview()
  }))

  function attachmentIcon(att: { filename?: string, contentType?: string, encrypted?: boolean }): IconName {
    if (att.encrypted) return 'secure'
    const kind = attachmentPreviewKind(att)
    if (kind === 'pdf') return 'file-document'
    if (kind === 'image') return 'file-image'
    if (kind === 'text') return 'file-text'
    return 'attachment'
  }

  const closeOnEscape = onWindowKey('Escape', closePreview, { stop: true })

  function formatSize(bytes: number) {
    if (typeof bytes !== 'number' || !isFinite(bytes)) return ''
    if (bytes < 1024) return bytes + ' B'
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
  }

  function closePreviewFromBackdrop(e: MouseEvent) {
    if (e.target === e.currentTarget) closePreview()
  }

  function followLinks(el: HTMLElement) {
    const middle = (e: MouseEvent) => { if (e.button === 1) handleContentClick(e) }
    el.addEventListener('click', handleContentClick)
    el.addEventListener('auxclick', middle)
    return () => { el.removeEventListener('click', handleContentClick); el.removeEventListener('auxclick', middle) }
  }

  function handleContentClick(e: MouseEvent) {
    const link = (e.target as Element | null)?.closest?.('a[href]')
    if (!link || !(e.currentTarget as Element).contains(link)) return
    e.preventDefault()
    const href = (link.getAttribute('href') || '').trim()
    const mail = parseMailto(href)
    if (mail) {
      openInCompose({ to: mail.to, cc: mail.cc, bcc: mail.bcc, subject: mail.subject, body: mail.body }, {})
      return
    }
    if (!/^https?:/i.test(href)) return
    followWebLink(href, link.textContent || '')
  }

  function followWebLink(href: string, text: string) {
    if ($preferences.linkProtection) {
      linkToOpen = analyzeLink(href, text)
      return
    }
    openWeb($preferences.trackingProtection ? cleanUrl(href) : href)
  }

  function hasFlag(flags: string[], flag: string) {
    return flags.includes('\\' + flag) || flags.includes(flag)
  }
</script>

{#snippet signatureChip()}
  {#if signature}
    <span class="pgp-chip" class:verified={signature.trusted}>{signature.label}</span>
    {#if signature.who}<span class="pgp-signer" data-testid="pgp-signer">{signature.who}</span>{/if}
  {/if}
{/snippet}

{#snippet toolbar(msg: MailMessage)}
      <div class="header-actions" role="toolbar" aria-label="Message actions">
        <div class="tool-group">
          {#if onEditDraft}
            <button class="tool-btn" onclick={() => onEditDraft?.(msg.id)} title="Edit draft" aria-label="Edit draft"><Icon name="edit" /></button>
          {/if}
          <button class="tool-btn" onclick={handleReply} title="Reply (r)" aria-label="Reply"><Icon name="reply" /></button>
          <button class="tool-btn" onclick={handleReplyAll} title="Reply all" aria-label="Reply all"><Icon name="reply-all" /></button>
          <button class="tool-btn" onclick={handleForward} title="Forward" aria-label="Forward"><Icon name="forward" /></button>
        </div>
        <span class="tool-spacer"></span>
        <div class="tool-group">
          {#if !inArchive}
            <button class="tool-btn" onclick={(e) => actOnce(e, 'archive')} title="Archive (a)" aria-label="Archive"><Icon name="archive" /></button>
          {/if}
          {#if inJunk}
            <button class="tool-btn" onclick={(e) => actOnce(e, 'notJunk')} title="Not junk" aria-label="Not junk"><Icon name="inbox" /></button>
          {:else}
            <button class="tool-btn" onclick={(e) => actOnce(e, 'junk')} title="Mark as junk" aria-label="Mark as junk"><Icon name="junk" /></button>
          {/if}
          <button class="tool-btn" onclick={(e) => actOnce(e, 'delete')} title="Delete (d)" aria-label="Delete"><Icon name="trash" /></button>
          <button class="tool-btn star" class:starred={hasFlag(msg.flags || [], 'Flagged')} onclick={() => act(hasFlag(msg.flags || [], 'Flagged') ? 'unstar' : 'star')} title={hasFlag(msg.flags || [], 'Flagged') ? 'Unstar (s)' : 'Star (s)'} aria-label={hasFlag(msg.flags || [], 'Flagged') ? 'Unstar' : 'Star'} aria-pressed={hasFlag(msg.flags || [], 'Flagged') ? 'true' : 'false'}>
            <Icon name={hasFlag(msg.flags || [], 'Flagged') ? 'starred' : 'unstarred'} />
          </button>
          {#if !onEditDraft && onSnoozed}{#key `${msg.folder}/${msg.id}`}<SnoozeControl draft={snoozeDraft} messageId={msg.id} folder={$store.activeFolder} onSnoozed={snoozed} onError={(m) => onProblem?.(m)} />{/key}{/if}
          <button class="tool-btn" title="More" aria-label="More" aria-haspopup="menu" aria-expanded={moreAt !== null} onclick={(e) => openMore(e, msg)}><Icon name="more" /></button>
        </div>
      </div>
{/snippet}

{#snippet backButton()}
  <button class="back-btn" aria-label="Back to message list" title="Back" onclick={() => selectMessage(null)}><Icon name="back" /></button>
{/snippet}

{#snippet attachmentRow(att: Attachment)}
  <div class="attachment-item">
    <button
      class="att-main"
      disabled={!att.id || downloadingId !== null}
      title={att.id
        ? (att.encrypted ? `Decrypt and preview ${att.filename}` : attachmentPreviewKind(att) ? `Preview ${att.filename}` : `Download ${att.filename}`)
        : 'Download is not available for this attachment yet'}
      onclick={() => void openAttachment(att)}
    >
      <span class="att-icon"><Icon name={attachmentIcon(att)} size={20} /></span>
      <div class="att-info">
        <span class="att-name">{att.filename}</span>
        <span class="att-size">{formatSize(att.size)}</span>
      </div>
      {#if att.id && (att.encrypted || attachmentPreviewKind(att))}
        <span class="att-preview-hint"><Icon name="preview" /></span>
      {/if}
    </button>
    <button
      class="att-download"
      disabled={!att.id || downloadingId !== null}
      title={`Download ${att.filename}`}
      aria-label={`Download ${att.filename}`}
      onclick={() => void handleDownloadAttachment(att)}
    ><Icon name="download" /></button>
  </div>
{/snippet}

{#if $store.selectedMessageId}
  {@const msg = $store.messages.find(m => m.id === $store.selectedMessageId)}
  {#if msg}
    <div class="message-view">
    <HeaderBar controlsStart={startControls} controlsEnd label="Message header bar" class="reading-headerbar">
      {#snippet start()}{@render backButton()}{/snippet}
      {#snippet title()}{#if $layout !== 'narrow'}{@render toolbar(msg)}{/if}{/snippet}
    </HeaderBar>
    <div class="view-header">
      <div class="header-left">
        <span class="avatar" aria-hidden="true" data-initial={(msg.from || msg.fromAddress || '?').replace(/[^\p{L}\p{N}]/gu, '').slice(0, 1).toUpperCase()}></span>
        <div class="subject-area">
          <h2 class="message-subject">{msg.subject || '(no subject)'}</h2>
          <div class="message-meta">
            <span class="sender">From: {msg.from || msg.fromAddress || '(no sender)'}{#if msg.fromAddress && msg.from && msg.from !== msg.fromAddress}{' '}&lt;{msg.fromAddress}&gt;{/if}{#if auth.verified}<span class="auth-verified" role="img" aria-label={auth.verified} title={auth.verified}><Icon name="secure" /></span>{/if}</span>
            <span class="recipient">To: {msg.to?.join(', ')}</span>
            {#if msg.cc?.length}<span class="recipient" data-testid="header-cc">Cc: {msg.cc.join(', ')}</span>{/if}
            {#if msg.bcc?.length}<span class="recipient" data-testid="header-bcc">Bcc: {msg.bcc.join(', ')}</span>{/if}
            <span class="date">{formatFullDate(msg.date || '')}</span>
          </div>
        </div>
      </div>
      {#if msg.pgp && msg.pgp.encrypted}
        <div class="pgp-banner" class:pgp-banner-decrypted={!!msg.pgp.decrypted}>
          <div class="pgp-banner-row">
            <span class="pgp-ico">🔐</span>
            {#if msg.pgp.decrypted}
              <span class="pgp-title">Encrypted message — <b>decrypted</b> below{#if msg.pgp.via === 'gnupg'}{' '}<span class="pgp-via">by GnuPG</span>{/if}{#if msg.pgp.kind === 'smime'}{' '}<span class="pgp-via">with S/MIME</span>{/if}</span>
              {#if isUnsigned(msg.pgp)}<span class="pgp-chip">{NOT_SIGNED}</span>{/if}
            {:else}
              <span class="pgp-title">Encrypted message — <b>cannot decrypt</b></span>
            {/if}
            {@render signatureChip()}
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
      {:else if signature}
        <div class="pgp-banner" class:pgp-banner-decrypted={signature.trusted} data-testid="pgp-signed">
          <div class="pgp-banner-row">
            <span class="pgp-ico">🔏</span>
            <span class="pgp-title">Signed message{msg.pgp?.kind === 'smime' ? ' (S/MIME)' : ''}</span>
            {@render signatureChip()}
          </div>
        </div>
      {/if}
    </div>

      {#if certificateChange}
        <Banner warning testId="certificate-changed" title={certificateChange} />
      {/if}
      {#if auth.warnings.length}
        <Banner warning testId="auth-warning" title={auth.warnings.join(' ')} />
      {/if}

      {#if unsub}
        {#if inJunk}
          <Banner warning title="This looks like spam. Unsubscribing would only confirm that your address is read; delete it instead." />
        {:else}
          <Banner title={`Newsletter from ${msg.from || msg.fromAddress || 'this sender'}`} actionLabel="Unsubscribe" actionTitle={unsubTitle(unsub)} onAction={() => unsubscribe(unsub)} />
        {/if}
      {/if}

      {#if isSnoozedFolder($store.activeFolder) && onWoken}
        {#key `${$store.activeAccountId}/${$store.activeFolder}/${msg.id}/${snoozeVersion}`}<SnoozedBanner messageId={msg.id} folder={$store.activeFolder} {onWoken} onError={(m) => onProblem?.(m)} />{/key}
      {/if}

      <div class="message-content" {@attach followLinks} {@attach linkPreview}>
        <div class="pane-clamp">
        {#key `${$store.activeAccountId}/${msg.folder}/${msg.id}/${$preferences.conversationView}`}
        <Conversation id={msg.id} folder={msg.folder || $store.activeFolder} enabled={$preferences.conversationView && !onEditDraft} onSaved={announce}>
        {#if msg.invitation && !msg.loadError && (!msg.pgp?.encrypted || msg.pgp.decrypted)}
          {#key `${msg.folder}/${msg.id}`}<InvitationCard messageId={msg.id} originalId={msg.messageId} folder={msg.folder} invitation={msg.invitation} sender={msg.fromAddress || ''} />{/key}
        {/if}
        {#if found.length && !msg.loadError}
          {#key `${msg.folder}/${msg.id}`}<FoundEvents events={found} account={ownerOf(msg.id)} />{/key}
        {/if}
        {#if msg.loadError}
          <p class="load-error" role="alert">{msg.loadError}</p>
        {:else if msg.bodyHtml}
          {#if remoteBlocked}
            <div class="remote-images-banner">
              {#if imagesLocked}
                Remote images stay blocked: without a verified signature they could send the decrypted text to someone else.
              {:else}
                Remote images blocked
                <button type="button" onclick={() => (imagesLoadedFor = msg.id)}>Load images</button>
              {/if}
            </div>
          {/if}
          {#if trackersBlocked > 0 || $preferences.safeView}
            <p class="body-notes">
              {#if $preferences.safeView}
                {#if simplified}
                  <span>Simplified view</span>
                  <button type="button" class="link-btn" onclick={() => (originalFor = msg.id)}>Show Original Formatting</button>
                {:else}
                  <span>Original formatting</span>
                  <button type="button" class="link-btn" onclick={() => (originalFor = null)}>Show Simplified View</button>
                {/if}
              {/if}
              {#if trackersBlocked > 0}
                <span data-testid="trackers-blocked">{trackersBlocked} tracker{trackersBlocked === 1 ? '' : 's'} blocked</span>
              {/if}
            </p>
          {/if}
          <div class="html-body" class:simplified data-testid="html-body">{@html safeHtml}</div>
        {:else if msg.body}
          <div class="plain-body">{#each plainSegments as seg, i (i)}{#if seg.href}<a href={seg.href} target="_blank" rel="noopener noreferrer">{seg.text}</a>{:else}{seg.text}{/if}{/each}</div>
        {:else if smime}
          <p class="empty-body">{msg.pgp?.kind === 'smime' ? 'This S/MIME message is not open' : 'This message is S/MIME encrypted or signed in a form Leoposta cannot open'}. The protected part is attached below as {(msg.attachments || []).find(a => /p7m$/i.test(a.filename))?.filename || 'smime.p7m'}.</p>
        {:else if !msg.pgp?.encrypted || msg.pgp?.decrypted}
          {#if !msg.bodyLoaded}
            <p class="loading-body" aria-busy="true">Loading…</p>
          {:else}
            <p class="empty-body">This message has no visible content.</p>
          {/if}
        {/if}
        </Conversation>
        {/key}
        </div>
      </div>

      {#if files.length > 0}
        <div class="attachments">
          <h3><Icon name="attachment" size={14} /> {files.length} Attachment{files.length !== 1 ? 's' : ''}</h3>
          <div class="attachment-list">
            {#each files as att, i (i)}
              {@render attachmentRow(att)}
            {/each}
          </div>
        </div>
      {/if}

      {#if msg.pgp && (msg.pgp.outside || outsideFiles.length > 0)}
        <section class="pgp-outside" data-testid="pgp-outside" aria-labelledby="pgp-outside-title">
          <h3 id="pgp-outside-title"><Icon name="warning" size={14} /> {msg.pgp.encrypted ? 'Outside the encrypted part' : 'Not signed'}</h3>
          <p>{msg.pgp.encrypted ? 'This was not encrypted' + (msg.pgp.signed ? ' and the signature does not cover it' : '') : 'The signature does not cover this'}. Anyone could have added it to the mail.</p>
          {#if msg.pgp.outside?.html}<p>It has a formatted (HTML) part, which is not shown.</p>{/if}
          {#if msg.pgp.outside?.text}<div class="plain-body pgp-outside-text">{msg.pgp.outside.text}</div>{/if}
          {#if outsideFiles.length > 0}
            <div class="attachment-list">
              {#each outsideFiles as att, i (i)}
                {@render attachmentRow(att)}
              {/each}
            </div>
          {/if}
        </section>
      {/if}

      {#if attachmentError && attachmentError.messageId === msg.id}
        <p class="att-error" role="alert">{attachmentError.text}</p>
      {/if}
      {#if $layout === 'narrow'}
        <div class="reading-bottombar">{@render toolbar(msg)}</div>
      {/if}
    </div>
  {:else}
    <div class="message-gone">
      <HeaderBar controlsStart={startControls} controlsEnd label="Message header bar" class="reading-headerbar">
        {#snippet start()}{@render backButton()}{/snippet}
      </HeaderBar>
      <StatusPage class="no-message" compact icon="warning" title="Message Not Found" description="This message is no longer in this folder." />
    </div>
  {/if}
{:else}
  <StatusPage class="no-message" compact icon="unread" title="No Message Selected" />
{/if}

{#if moreAt && moreItems.length}
  <ContextMenu x={moreAt.x} y={moreAt.y} anchorX={moreAt.anchor} label="More" items={moreItems} onClose={() => { moreAt = null }} />
{/if}

{#if linkToOpen}
  <LinkDialog link={linkToOpen} onOpen={openWeb} onCopy={(url) => navigator.clipboard.writeText(url)} onClose={() => { linkToOpen = null }} />
{/if}

{#if contactFrom}
  <AddContactDialog people={contactFrom} onClose={() => { contactFrom = null }} />
{/if}

{#if headersFor}
  <HeadersDialog messageId={headersFor.id} folder={headersFor.folder} subject={headersFor.subject} onClose={() => { headersFor = null }} />
{/if}

{#if preview}
  <div class="preview-backdrop lp-backdrop" onclick={closePreviewFromBackdrop} role="presentation" {@attach closeOnEscape}>
    <div class="preview-modal lp-dialog" role="dialog" aria-modal="true" aria-label={`Preview ${preview.title}`} tabindex="-1">
      <div class="preview-header">
        <span class="att-icon"><Icon name={attachmentIcon(preview.att)} size={20} /></span>
        <span class="preview-title">{preview.title}</span>
        {#if previewSignature}
          <span class="pgp-chip" class:verified={previewSignature.trusted} data-testid="preview-signature" title={previewSignature.who}>{previewSignature.label}</span>
        {/if}
        <span class="preview-size">{formatSize(preview.blob ? preview.blob.size : preview.att.size || 0)}</span>
        {#if !preview.att.encrypted || preview.blob}
          <button class="preview-btn" onclick={downloadFromPreview} title="Download" aria-label="Download"><Icon name="download" size={14} /> Download</button>
        {/if}
        <button class="preview-btn" onclick={closePreview} title="Close (Esc)" aria-label="Close preview"><Icon name="close" size={14} /></button>
      </div>
      <div class="preview-body">
        {#if preview.gnupgAsk}
          <div class="preview-unlock"><GnupgConsent mode="message" keyIds={preview.gnupgAsk} onDecided={async () => { if (preview) { preview.gnupgAsk = null; await decryptIntoPreview() } }} /></div>
        {:else if preview.locked}
          <form class="preview-unlock" onsubmit={unlockAndDecrypt}>
            <label for="preview-pass">Your private key is locked. Enter its passphrase to open this file.</label>
            <div class="preview-unlock-row">
              <input id="preview-pass" type="password" autocomplete="off" {@attach focusOnMount} bind:value={unlockPassphrase} placeholder="Key passphrase" disabled={unlockBusy} />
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
            <button class="preview-btn" onclick={() => preview?.info && void downloadPart(part)} disabled={partBusy !== null} title={`Download ${part.filename}`}><Icon name="download" size={14} /> {part.filename} <span class="preview-size">{formatSize(part.size)}</span></button>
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
  .message-view { display: flex; flex-direction: column; height: 100%; min-width: 0; overflow: hidden; flex: 1; }
  .view-header { display: flex; flex-direction: column; gap: 12px; padding: 18px 24px; border-bottom: 1px solid var(--color-border); }
  .view-header > :global(*) { width: 100%; max-width: 800px; margin-inline: auto; }
  .pane-clamp { max-width: 800px; margin-inline: auto; }
  .message-gone { display: flex; flex-direction: column; height: 100%; flex: 1; min-width: 0; }
  .message-view :global(.reading-headerbar) { height: auto; min-height: 46px; }
  .message-view :global(.headerbar.reading-headerbar > .title) { flex-direction: row; padding: 0; overflow: visible; filter: none; }
  :global(:root[data-backdrop]) .header-actions .tool-group > :global(.tool-btn) { opacity: 0.5; }
  .reading-bottombar { display: flex; flex: none; padding: 6px 7px; border-top: 1px solid var(--color-border); }
  .avatar { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 40px; height: 40px; border-radius: 50%; background: var(--color-accent-soft); color: var(--color-text); font-weight: 700; }
  .avatar::before { content: attr(data-initial); }
  .header-left { display: flex; align-items: flex-start; gap: 16px; min-width: 0; }
  .back-btn { display: inline-flex; align-items: center; justify-content: center; width: 34px; height: 34px; padding: 0; background: transparent; border: none; border-radius: var(--radius-sm); color: var(--color-text); cursor: pointer; flex-shrink: 0; }
  .back-btn:hover { background: var(--color-hover); }
  .subject-area { flex: 1; min-width: 0; }
  .message-subject { font-size: 18px; font-weight: 600; color: var(--color-text); margin-bottom: 8px; word-break: break-word; }
  .message-meta { display: flex; flex-direction: column; gap: 4px; }
  .message-meta span { font-size: 13px; color: var(--color-text-secondary); }
  .message-meta .auth-verified { display: inline-flex; vertical-align: -3px; margin-left: 6px; color: var(--success-color, #26a269); }
  .header-actions { display: flex; flex: 1; flex-wrap: wrap; align-items: center; gap: 4px 6px; min-width: 0; }
  .tool-group { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; }
  .tool-spacer { flex: 1; }
  .tool-btn { display: inline-flex; align-items: center; justify-content: center; width: 34px; height: 34px; padding: 0; background: transparent; border: none; border-radius: var(--radius-sm); color: var(--color-text); cursor: pointer; transition: background-color var(--motion-hover, 200ms) var(--ease-out, ease-out); }
  .tool-btn:hover, .tool-btn[aria-expanded="true"] { background: color-mix(in srgb, currentColor 7%, transparent); }
  .tool-btn:active { background: color-mix(in srgb, currentColor 16%, transparent); }
  .tool-btn.starred { color: var(--color-star); }
  .message-content { flex: 1; overflow-y: auto; padding: 24px; font-size: 14px; line-height: 1.7; color: var(--color-text); contain: paint; isolation: isolate; }
  .message-content :global(.html-body) { position: relative; contain: layout paint; isolation: isolate; overflow-wrap: anywhere; }
  .message-content :global(img) { max-width: 100%; height: auto; }
  .message-content :global(a) { color: var(--color-accent); text-decoration: underline; }
  .message-content :global(pre) { background: var(--color-bg); border: 1px solid var(--color-border); border-radius: var(--radius-sm); padding: 12px; overflow-x: auto; font-size: 13px; }
  .message-content :global(.plain-body) { white-space: pre-wrap; word-wrap: break-word; }
  .load-error { color: var(--color-danger); padding: 24px; text-align: center; }
  .loading-body { color: var(--color-text-secondary); padding: 40px; text-align: center; animation: fade-in var(--motion-dialog) var(--ease-out) 250ms both; }
  .empty-body { color: var(--color-text-secondary); font-style: italic; padding: 40px; text-align: center; }

  .pgp-banner {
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
  .pgp-signer { font-size: 12px; color: var(--color-text-secondary); overflow-wrap: anywhere; }
  .pgp-armor { margin: 8px 0 0 26px; }
  .pgp-armor summary { cursor: pointer; font-size: 12px; color: var(--color-text-secondary); }
  .pgp-armor pre {
    max-height: 240px; overflow: auto; margin-top: 6px;
    background: var(--code-bg); color: var(--code-fg); padding: 10px 12px; border-radius: 6px;
    font-size: 11px; line-height: 1.4; white-space: pre-wrap; word-break: break-word;
  }
  .attachments { padding: 16px 24px; border-top: 1px solid var(--color-border); background: var(--color-bg); }
  .attachments > :global(*) { max-width: 800px; margin-inline: auto; }
  .pgp-outside { flex-shrink: 0; max-height: 40%; overflow-y: auto; padding: 16px 24px; border-top: 1px solid var(--color-border); background: var(--color-bg-secondary); font-size: 13px; color: var(--color-text-secondary); }
  .pgp-outside h3 { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; font-size: 13px; font-weight: 600; color: var(--color-star); }
  .pgp-outside p { margin: 0 0 8px; }
  .pgp-outside-text { margin-bottom: 8px; overflow-wrap: anywhere; }
  .attachments h3 { display: flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; color: var(--color-text-secondary); margin-bottom: 12px; }
  .attachment-list { display: flex; flex-flow: row wrap; gap: 8px; }
  .attachment-item { display: flex; flex: 1 1 220px; max-width: 100%; min-width: 0; align-items: stretch; gap: 4px; background: var(--color-surface); border: 1px solid var(--color-border); box-shadow: var(--shadow-sm); border-radius: var(--radius-md); transition: all var(--transition); }
  .attachment-item:hover { border-color: var(--color-accent); background: var(--color-hover); }
  .att-main { flex: 1; display: flex; align-items: center; gap: 10px; padding: 10px 14px; background: transparent; border: none; cursor: pointer; text-align: left; min-width: 0; color: var(--color-text); }
  .att-main:disabled { opacity: 0.6; cursor: not-allowed; }
  .att-preview-hint { display: flex; color: var(--color-text-secondary); flex-shrink: 0; }
  .att-error { margin: 10px 24px; font-size: 13px; color: var(--color-danger); }
  .att-icon { display: flex; color: var(--color-text-secondary); flex-shrink: 0; }
  .att-info { display: flex; flex-direction: column; min-width: 0; flex: 1; }
  .att-name { font-size: 13px; font-weight: 500; color: var(--color-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .att-size { font-size: 12px; color: var(--color-text-secondary); }
  .att-download { display: flex; align-items: center; background: transparent; border: none; cursor: pointer; font-size: 16px; color: var(--color-accent); flex-shrink: 0; padding: 0 12px; }
  .att-download:disabled { opacity: 0.6; cursor: not-allowed; }
  .preview-backdrop { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.55); z-index: 10000; display: flex; align-items: center; justify-content: center; padding: 32px; }
  .preview-modal { background: var(--color-bg); border: 1px solid var(--color-border); border-radius: 12px; width: min(960px, 94vw); height: min(82vh, 900px); display: flex; flex-direction: column; overflow: hidden; box-shadow: 0 20px 60px rgba(0, 0, 0, 0.35); }
  .preview-header { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-bottom: 1px solid var(--color-border); }
  .preview-title { font-weight: 600; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
  .preview-size { color: var(--color-text-secondary); font-size: 12px; }
  .preview-btn { display: inline-flex; align-items: center; gap: 6px; background: var(--color-surface); border: 1px solid var(--color-border); border-radius: 6px; padding: 5px 10px; font-size: 13px; cursor: pointer; color: var(--color-text); }
  .preview-btn:hover { background: var(--color-hover); }
  .preview-body { flex: 1; overflow: auto; background: var(--color-bg-secondary); display: flex; }
  .preview-image { margin: auto; max-width: 100%; max-height: 100%; object-fit: contain; }
  .preview-text { margin: 0; padding: 16px; font-family: ui-monospace, monospace; font-size: 12px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; flex: 1; color: var(--color-text); }
  .preview-note { margin: auto; padding: 16px; color: var(--color-text-secondary); font-size: 13px; }
  @media (max-width: 768px) {
    .view-header { padding: 12px; }
    .message-subject { font-size: 16px; }
    .message-content { padding: 16px; }
    .attachments { padding: 12px; }
  }
  .message-content :global(.body-notes) { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; margin: 0 0 8px; font-size: 83.33%; color: var(--color-text-secondary); }
  .message-content :global(.link-btn) { padding: 0; border: 0; background: none; font: inherit; color: var(--color-accent); cursor: pointer; }
  .message-content :global(.link-btn:hover) { text-decoration: underline; }
  .message-content :global(.html-body.simplified) { max-width: 72ch; line-height: 1.5; color: var(--color-text); }
  .message-content :global(.html-body.simplified img) { max-width: 100%; height: auto; }
  .message-content :global(.html-body.simplified h1), .message-content :global(.html-body.simplified h2), .message-content :global(.html-body.simplified h3), .message-content :global(.html-body.simplified h4), .message-content :global(.html-body.simplified h5), .message-content :global(.html-body.simplified h6) { margin: 16px 0 8px; font-weight: 700; line-height: 1.25; }
  .message-content :global(.html-body.simplified h1) { font-size: 1.5em; }
  .message-content :global(.html-body.simplified h2) { font-size: 1.3em; }
  .message-content :global(.html-body.simplified h3) { font-size: 1.15em; }
  .message-content :global(.html-body.simplified p) { margin: 0 0 10px; }
  .message-content :global(.html-body.simplified ul), .message-content :global(.html-body.simplified ol) { margin: 0 0 10px; padding-left: 24px; }
  .message-content :global(.html-body.simplified ul) { list-style: disc; }
  .message-content :global(.html-body.simplified ol) { list-style: decimal; }
  .message-content :global(.html-body.simplified blockquote) { margin: 8px 0; padding-left: 12px; border-left: 3px solid var(--color-border, rgba(128,128,128,.4)); color: var(--color-text-secondary); }
  .message-content :global(.html-body.simplified table) { border-collapse: collapse; margin: 8px 0; }
  .message-content :global(.html-body.simplified th), .message-content :global(.html-body.simplified td) { padding: 4px 8px; border: 1px solid var(--color-border, rgba(128,128,128,.4)); text-align: left; }
  .message-content :global(.html-body.simplified a) { color: var(--color-accent); }
  .message-content :global(.remote-images-banner) { padding: 6px 10px; margin-bottom: 8px; font-size: 13px; background: rgba(128,128,128,.15); border-radius: 6px; display: flex; gap: 8px; align-items: center; }
</style>
