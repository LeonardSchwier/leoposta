<script lang="ts">
  import { spellAttrs } from '../lib/spell'
  import { runGrammarCheck, type GrammarHint } from '../lib/grammar'
  import { get } from 'svelte/store'
  import { preferences, undoDelayFor } from '../lib/preferences'
  import { formatDateTime } from '../lib/dateFormat'
  import type { SentInfo } from '../lib/sentInfo'
  import { apiFetch, ApiError, MailAPI } from '../api'
  import { store, getState, setComposeTo, setComposeCc, setComposeBcc, setComposeSubject, setComposeBody, setComposeScheduled, clearCompose, setComposing } from '../store'
  import Dialog from './Dialog.svelte'
  import { cleanBody, markdownBody, plainHtml, textAlternative } from '../lib/composePaste'
  import FormatBar from './FormatBar.svelte'
  import { flushSync, onDestroy, onMount } from 'svelte'
  import { createDebouncer } from '../lib/debounce'
  import { focusOnMount } from './attach'
  import { addQueuedMessage, discardQueuedMessage, holdQueuedMessage } from '../lib/offlineQueue'
  import { accountHeaders } from '../lib/accountHeader'
  import { arrangeBody, normalizeAccount, type Signature } from '../lib/signature'
  import { fileToAttachment, type OutboundAttachment, AttachmentTooLargeError } from '../lib/attachments'
  import RecipientAutocomplete from './RecipientAutocomplete.svelte'
  import { splitRecipients, recipientAddress } from '../lib/recipients'
  import { ownerOf, rowId } from '../lib/mailRef'
  import { quoteOriginal, quoteOriginalHtml, threadHeaders, type ReplyMode } from '../lib/reply'
  import { decryptedQuote, hasQuoteNodes, removeQuoteNodes, QUOTE_ATTRIBUTE, type DecryptedQuote } from '../lib/decryptedQuote'
  import Icon from './Icon.svelte'
  import { isOwnSender, replySender, senderOptions } from '../lib/sender'
  import type { MailMessage } from '../store'
  import { pgpStatus, pgpFindOnline, foundNotes, type PgpStatus } from '../lib/pgp'
  import { smimeStatus } from '../lib/smime'
  import { isUnsure, newSendId, type UnsureCode } from '../lib/sendId'
  import { PROTECTIONS, isLockedAnswer, type ProtectionMethod } from '../lib/mailProtection'

  let { onClose, onDraftSaved, onSent }: { onClose: () => void, onDraftSaved?: (folder: string, queued?: boolean) => void, onSent?: (info?: SentInfo) => void } = $props()

  const draft = getState().composeDraft
  const account = draft?.account ?? getState().composeAccount ?? getState().accounts.find((a) => a.id === getState().activeAccountId)?.email ?? ''
  const routed = (id: string) => (ownerOf(id) ? id : rowId(id, account))

  let toValue   = $state(getState().composeTo.join(', '))
  let ccValue   = $state(getState().composeCc.join(', '))
  let bccValue  = $state(getState().composeBcc.join(', '))

  let subjectInput = $state(getState().composeSubject || '')
  let bodyInput    = $state(getState().composeBody || '')

  let plain = $state<HTMLTextAreaElement>()!
  let editor = $state<HTMLDivElement>()!
  const initialHtml = cleanBody(draft?.bodyHtml || '')
  let bodyHtml = $state(initialHtml)
  let rich = $state(Boolean(initialHtml))
  let pending = $state.raw<{ text: string, html: string, range?: Range } | null>(null)

  function updateRich() {
    dropStandards()
    bodyHtml = editor.innerHTML
    bodyInput = editor.innerText ?? editor.textContent ?? ''
    setComposeBody(bodyInput)
  }

  function messageBody() {
    const thread = fullOriginal && mode ? threadHeaders(fullOriginal, mode)
      : draft?.inReplyTo ? { inReplyTo: draft.inReplyTo, references: draft.references } : {}
    const html = rich ? cleanBody(bodyHtml) : ''
    return html ? { body: textAlternative(html), bodyHtml: html, ...thread } : { body: bodyInput, ...thread }
  }

  function paste(event: ClipboardEvent) {
    const data = event.clipboardData
    if (!data) {
      if (rich) event.preventDefault()
      return
    }
    const text = data.getData('text/plain')
    const rawHtml = data.getData('text/html')
    const html = cleanBody(rawHtml)
    if (!text && !html) {
      if (rich) event.preventDefault()
      return
    }
    const formatted = /<(?:a|strong|b|em|i|u|del|ul|ol|table|h[1-6]|blockquote)\b/i.test(html)
    const rendered = formatted ? null : markdownBody(text)
    if (!rendered && !rawHtml && !rich) return
    event.preventDefault()
    const selection = window.getSelection()
    const range = rich && selection?.rangeCount && editor.contains(selection.getRangeAt(0).commonAncestorContainer)
      ? selection.getRangeAt(0).cloneRange() : undefined
    if (rendered) {
      pending = { text, html: rendered, range }
      return
    }
    insertPaste(text, html, range)
  }

  function choosePaste(format: boolean) {
    const item = pending
    if (!item) return
    flushSync(() => { pending = null })
    insertPaste(item.text, format ? item.html : '', item.range)
  }

  function becomeRich(): Range {
    const { selectionStart, selectionEnd, value } = plain
    flushSync(() => { rich = true })
    const selected = document.createElement('template')
    selected.innerHTML = plainHtml(value.slice(selectionStart, selectionEnd))
    if (!selected.content.firstChild) selected.content.append('')
    const first = selected.content.firstChild as ChildNode
    const last = selected.content.lastChild as ChildNode
    editor.innerHTML = plainHtml(value.slice(0, selectionStart))
    editor.append(selected.content)
    editor.insertAdjacentHTML('beforeend', plainHtml(value.slice(selectionEnd)))
    if (selectionEnd === value.length && value.endsWith('\n')) editor.append(document.createElement('br'))
    const range = document.createRange()
    range.setStartBefore(first)
    range.setEndAfter(last)
    return range
  }

  function select(wanted?: Range): Range {
    editor.focus()
    let range = wanted
    if (!range) {
      range = document.createRange()
      range.selectNodeContents(editor)
      range.collapse(false)
    }
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    return range
  }

  let lastRange: Range | undefined

  function rememberRange() {
    const selection = window.getSelection()
    if (rich && editor && selection?.rangeCount && editor.contains(selection.getRangeAt(0).commonAncestorContainer)) lastRange = selection.getRangeAt(0).cloneRange()
  }

  function currentRange(): Range | undefined {
    rememberRange()
    return lastRange && editor.contains(lastRange.commonAncestorContainer) ? lastRange.cloneRange() : undefined
  }

  const DEFAULTS = { fontSize: ['7', 'xxx-large'], foreColor: ['#010101', 'rgb(1, 1, 1)'] } as const

  function dropStandards() {
    for (const element of editor.querySelectorAll<HTMLElement>('[style], font')) {
      if (element.style.fontSize === DEFAULTS.fontSize[1]) element.style.fontSize = ''
      if (element.style.color === DEFAULTS.foreColor[1]) element.style.color = ''
    }
  }

  function format(command: string, value?: string) {
    const untouched = snapshot() === pristine
    const range = select(rich ? currentRange() : becomeRich())
    const nothingSelected = range.toString() === ''
    const standard = value === 'default' && (command === 'fontSize' || command === 'foreColor') ? command : null
    document.execCommand?.('styleWithCSS', false, 'true')
    document.execCommand?.(command, false, standard ? DEFAULTS[standard][0] : value)
    if (command === 'removeFormat') document.execCommand?.('unlink')
    updateRich()
    if (untouched && nothingSelected && !command.startsWith('insert')) pristine = snapshot()
  }

  function linkRange(): Range | undefined {
    return rich ? currentRange() : undefined
  }

  function leaveLink(range?: Range) {
    if (rich) select(range)
    else plain.focus()
  }

  function link(address: string, range?: Range) {
    const target = select(rich ? range : becomeRich())
    if (target.toString() === '') {
      const anchor = document.createElement('a')
      anchor.href = address
      anchor.textContent = address
      document.execCommand?.('insertHTML', false, anchor.outerHTML)
    } else document.execCommand?.('createLink', false, address)
    updateRich()
  }

  function insertPaste(text: string, html: string, range?: Range) {
    if (!html && !text) return
    if (!rich && !html) {
      plain.focus()
      if (!document.execCommand?.('insertText', false, text)) {
        plain.setRangeText(text, plain.selectionStart, plain.selectionEnd, 'end')
        plain.dispatchEvent(new Event('input', { bubbles: true }))
      }
      return
    }
    if (!rich) range = becomeRich()
    range = select(range)
    const source = html || plainHtml(text)
    if (!document.execCommand?.('insertHTML', false, source)) {
      const fragment = range.createContextualFragment(source)
      const last = fragment.lastChild
      range.deleteContents()
      range.insertNode(fragment)
      if (last) {
        range.setStartAfter(last)
        range.collapse(true)
      }
    }
    updateRich()
  }

  const original = getState().composeOriginalMessage
  const mode: ReplyMode | null = original ? (getState().composeForward ? 'forward' : 'reply') : null
  let fullOriginal: MailMessage | null = original
  async function loadOriginal(): Promise<MailMessage | null> {
    if (!original) return null
    if (mode === 'reply' && original.bodyLoaded && !original.loadError) return original
    try {
      const full = await MailAPI.message(routed(original.id), original.folder || getState().activeFolder)
      if (full) fullOriginal = { ...original, ...full }
    } catch { }
    return fullOriginal
  }

  async function loadSignature(): Promise<Signature | null> {
    const own = getState().accounts.find((a) => a.email.toLowerCase() === account.toLowerCase())
    if (own?.signature) return own.signature
    try {
      const res = await apiFetch('/api/account', { headers: accountHeaders(account) })
      if (!res.ok) return null
      const raw = await res.json()
      if (!raw || raw.connected === false || !raw.signature) return null
      return normalizeAccount(raw as Record<string, unknown>).signature
    } catch { return null }
  }
  let seeded = $state(false)
  let disposed = false
  onDestroy(() => { disposed = true })
  const initialBody = getState().composeBody
  function seedRich(html: string) {
    const refocus = !rich && document.activeElement === plain
    if (!rich) {
      const typed = bodyInput
      flushSync(() => { rich = true })
      editor.innerHTML = plainHtml(typed)
    }
    const typedNodes = editor.childNodes.length
    editor.insertAdjacentHTML('beforeend', html)
    updateRich()
    if (!refocus) return
    editor.focus()
    const range = document.createRange()
    range.setStart(editor, typedNodes)
    range.collapse(true)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }

  function seedText(orig: MailMessage | null, sig: Signature | null) {
    const signature = sig && sig.enabled && sig.text.trim() ? sig.text : ''
    const position = sig?.position ?? 'standard'
    const formatted = orig && mode ? quoteOriginalHtml(orig, mode) : ''
    const quote = orig && mode ? quoteOriginal(orig, mode) : ''
    if (!formatted && !rich) {
      const extra = arrangeBody(signature, position, '', quote, '\n')
      if (!extra) return
      const typed = bodyInput
      plain.setRangeText(extra, typed.length, typed.length, 'preserve')
      bodyInput = plain.value
      setComposeBody(bodyInput)
      return
    }
    const content = formatted || (quote ? `<div>${plainHtml(quote)}</div>` : '')
    const block = content && protectedQuote ? `<div ${QUOTE_ATTRIBUTE}>${content}</div>` : content
    const sign = plainHtml(signature)
    if (!block && !sign) return
    if (!block) seedRich('<br><br>' + sign)
    else if (position === 'after_quote') seedRich('<br><br>' + block + (sign ? '<br>' + sign : ''))
    else seedRich('<br><br>' + (sign ? sign + '<br><br>' : '') + block)
  }

  async function seedBody() {
    const [sig, orig] = await Promise.all([loadSignature(), loadOriginal()])
    if (disposed) return
    if (orig && mode && orig.pgp?.decrypted) protectQuote(decryptedQuote(orig, mode))
    const untouched = snapshot() === pristine
    if (initialBody === '') seedText(orig, sig)
    if (orig && mode === 'forward') await attachForwarded(orig)
    if (untouched) pristine = snapshot()
    seeded = true
  }

  function snapshot(): string {
    return JSON.stringify([toValue, ccValue, bccValue, subjectInput, bodyInput, bodyHtml, attachments.map(a => a.filename + ':' + a.content.length), pickedFrom])
  }
  let pristine = ''
  let confirmClose = $state(false)
  function requestClose() {
    if (savingDraft || sending || discarding) return
    const onlyCopy = draft && (draft.takenBack || (!draft.uid && !draft.scheduledId && draft.outboxId === undefined))
    if (!onlyCopy && snapshot() === pristine) { onClose(); return }
    confirmClose = true
  }

  async function removeSourceDraft() {
    if (draft?.draftSaveId) await MailAPI.discardDraftSave(draft.draftSaveId, account || undefined)
    else if (draft?.uid) await MailAPI.discardDraft(draft.uid, account || undefined)
  }

  async function discardAfterSend() {
    try { await removeSourceDraft() } catch (err) {
      alert('The message was sent, but its draft could not be removed from Drafts: ' + (err instanceof Error ? err.message : String(err)))
    }
  }

  let discarding = $state(false)
  async function discard() {
    if (discarding || sending || savingDraft) return
    if (draft?.takenBack && (draft.uid || draft.draftSaveId)) {
      discarding = true
      try {
        await removeSourceDraft()
      } catch (err) {
        discarding = false
        alert('The draft could not be removed from Drafts: ' + (err instanceof Error ? err.message : String(err)))
        return
      }
      onSent?.()
    }
    onClose()
  }

  async function attachForwarded(orig: MailMessage) {
    for (const att of orig.attachments ?? []) {
      if (!att.id) continue
      try {
        const res = await MailAPI.attachment(routed(orig.id), att.id, orig.folder || getState().activeFolder)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const blob = await res.blob()
        const file = new File([blob], att.filename || 'attachment', { type: att.contentType || blob.type })
        attachments.push({ ...await fileToAttachment(file), ...(orig.pgp?.decrypted && att.id.startsWith('pgp-') ? { decrypted: true } : {}) })
      } catch (err) {
        attachmentError = `Could not attach ${att.filename}: ${err instanceof Error ? err.message : String(err)}`
      }
    }
  }

  let showCc = $state(getState().composeCc.length > 0)
  let showBcc = $state(getState().composeBcc.length > 0)
  let showSchedule = $state(false)
  let scheduleDate = $state('')
  let scheduleTime = $state('')
  let scheduleError = $state<string | null>(null)
  let attachFile: HTMLInputElement | null = null
  let attachments = $state<(OutboundAttachment & { decrypted?: boolean })[]>(draft ? [...draft.attachments] : [])
  let attachmentError = $state<string | null>(null)

  function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  }

  function parseRecipients(value: string): string[] {
    return splitRecipients(value)
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (pending || unprotected || unsure) return
    if (e.key === 'Escape' && !e.defaultPrevented) {
      e.preventDefault()
      if (confirmClose) confirmClose = false
      else requestClose()
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault()
      handleSend()
      return
    }
    if (e.key === 'Tab') {
      const root = document.querySelector<HTMLElement>('.modal.compose')
      if (!root) return
      const focusables = Array.from(
        root.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
        )
      )
      if (focusables.length === 0) return
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      const active = document.activeElement as HTMLElement | null
      if (!active || !root.contains(active)) {
        e.preventDefault()
        first.focus()
        return
      }
      if (e.shiftKey && active === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && active === last) {
        e.preventDefault()
        first.focus()
      }
    }
  }

  let sending = $state(false)

  let sendError = $state<string | null>(null)

  let pgpSign = $state(false)
  let pgpEncrypt = $state(!!original?.pgp?.decrypted)
  let method = $state<ProtectionMethod>(original?.pgp?.decrypted && original.pgp.kind === 'smime' ? 'smime' : 'pgp')
  let hasCertificate = $state(false)
  const protection = $derived(PROTECTIONS[method])
  let encryptTouched = false
  let protectedQuote: DecryptedQuote | null = null
  let unprotected = $state<'send' | 'draft' | null>(null)

  function protectQuote(quote: DecryptedQuote) {
    protectedQuote = quote
    if (!encryptTouched) pgpEncrypt = true
    recheckPgp()
  }

  function holdsDecrypted(text: string): boolean {
    if (!protectedQuote) return false
    return attachments.some((a) => a.decrypted) || (rich && hasQuoteNodes(editor)) || protectedQuote.isIn(text)
  }

  function removeDecrypted() {
    unprotected = null
    attachments = attachments.filter((a) => !a.decrypted)
    if (!protectedQuote) return
    if (rich) {
      if (hasQuoteNodes(editor)) removeQuoteNodes(editor, protectedQuote)
      else editor.innerHTML = plainHtml(protectedQuote.withoutQuote(editor.innerText ?? textAlternative(editor.innerHTML)))
      updateRich()
    } else {
      bodyInput = protectedQuote.withoutQuote(bodyInput)
      setComposeBody(bodyInput)
    }
  }

  function continueUnprotected() {
    const action = unprotected
    flushSync(() => { unprotected = null })
    if (action === 'draft') void saveDraft(true)
    else if (action === 'send') void send(true)
  }

  function outgoingAttachments(): OutboundAttachment[] {
    return attachments.map(({ filename, content, contentType }) => ({ filename, content, contentType }))
  }

  let ownPgp = $state<PgpStatus | null>(null)
  let pgpAskPass = $state(false)
  let pgpPassphrase = $state('')
  let pgpPassError = $state<string | null>(null)
  let pgpUnlocking = $state(false)
  let pgpMissing = $state<string[]>([])
  let searching = $state(false)
  let searchNote = $state('')

  async function findKeys() {
    if (searching) return
    searching = true
    searchNote = ''
    try {
      searchNote = foundNotes(await pgpFindOnline(pgpMissing))
      recheckPgp()
    } catch (e) { searchNote = e instanceof Error ? e.message : String(e) } finally { searching = false }
  }
  const senderAccount = $derived($store.accounts.find((a) => a.email.toLowerCase() === account.toLowerCase()))
  const replyTo = getState().composeOriginalMessage
  let pickedFrom = $state<string | null>(draft?.from ?? null)
  const fromValue = $derived(pickedFrom ?? (replyTo ? replySender(senderAccount, replyTo, $store.folders) : ''))
  const suggested = $derived(draft?.from ?? (replyTo ? replySender(senderAccount, replyTo, $store.folders) : ''))
  const senders = $derived([...new Set([...senderOptions(senderAccount, suggested), ...senderOptions(senderAccount, fromValue)])])
  const lostSender = $derived(senderAccount && draft?.from && !isOwnSender(senderAccount, draft.from) ? draft.from : '')
  const chosenSender = () => senders.find((s) => s.toLowerCase() === fromValue.toLowerCase() && s.toLowerCase() !== senderAccount?.email.toLowerCase())
  const sender = () => { const from = chosenSender(); return from ? { from } : {} }

  onMount(() => {
    void Promise.allSettled([pgpStatus(account), smimeStatus(account)]).then(([keys, certificates]) => {
      if (keys.status === 'fulfilled') ownPgp = keys.value
      hasCertificate = certificates.status === 'fulfilled' && certificates.value.hasCertificate
      if (hasCertificate && !ownPgp?.hasPrivateKey && !pgpSign && !pgpEncrypt) method = 'smime'
    })
  })

  const pgpCheck = createDebouncer(300)
  function recheckPgp() {
    pgpCheck.cancel()
    if (!pgpEncrypt) { pgpMissing = []; return }
    const all = [...parseRecipients(toValue), ...parseRecipients(ccValue), ...parseRecipients(bccValue)]
      .map(r => recipientAddress(r)).filter(a => /^[^\s@<>]+@[^\s@<>]+$/.test(a))
    if (!all.length) { pgpMissing = []; return }
    pgpCheck.run(() => {
      const asked = method
      PROTECTIONS[asked].lookup(all, account).then(r => { if (asked === method) pgpMissing = r.missing }).catch(() => { })
    })
  }
  onDestroy(() => pgpCheck.cancel())

  function chooseMethod(next: ProtectionMethod) {
    method = next
    pgpMissing = []
    searchNote = ''
    pgpAskPass = false
    recheckPgp()
  }

  async function unlockAndSend(e: Event) {
    e.preventDefault()
    if (pgpUnlocking) return
    pgpUnlocking = true
    pgpPassError = null
    try {
      await protection.unlock(pgpPassphrase, account)
      pgpPassphrase = ''
      pgpAskPass = false
    } catch (err) {
      pgpPassError = err instanceof Error ? err.message : String(err)
      return
    } finally {
      pgpUnlocking = false
    }
    await handleSend()
  }

  const handleSend = () => send(false)

  const sendId = draft?.sendId ?? newSendId()
  let attemptedAt = draft?.attemptedAt
  let unsure = $state<{ code: UnsureCode, text: string, plainAllowed: boolean } | null>(null)

  function confirmResend() {
    const plainAllowed = unsure?.plainAllowed ?? false
    flushSync(() => { unsure = null })
    void send(plainAllowed, true)
  }

  async function send(plainAllowed: boolean, resend = false) {
    if (sending || savingDraft || discarding) return
    const to   = parseRecipients(toValue)
    const cc   = parseRecipients(ccValue)
    const bcc  = parseRecipients(bccValue)

    if (to.length)  setComposeTo(to)
    if (cc.length)  setComposeCc(cc)
    if (bcc.length) setComposeBcc(bcc)

    if (to.length === 0) {
      sendError = 'Please add at least one recipient'
      document.querySelector<HTMLElement>('#compose-to')?.focus()
      return
    }
    const invalid = [...to, ...cc, ...bcc].filter(r => !/^[^\s@<>]+@[^\s@<>]+$/.test(recipientAddress(r)))
    if (invalid.length) {
      sendError = `Not a valid email address: ${invalid.join(', ')}`
      return
    }

    sending = true
    sendError = null

    const pgp = { sign: pgpSign, encrypt: pgpEncrypt }
    const usePgp = pgp.sign || pgp.encrypt
    if (usePgp) {
      try {
        const recipients = [...to, ...cc, ...bcc].map(r => recipientAddress(r))
        const { missing, problem } = await protection.check(pgp, { recipients, account, scheduled: !!getState().composeScheduled })
        pgpMissing = missing
        if (problem === 'locked') {
          pgpAskPass = true
          sending = false
          return
        }
        if (problem) {
          sendError = problem
          sending = false
          return
        }
      } catch (err) {
        sendError = `Could not check the ${protection.keysName}: ` + (err instanceof Error ? err.message : String(err))
        sending = false
        return
      }
    }

    if (usePgp && chosenSender()) {
      sendError = 'Signing and encryption work with the account address only. Choose it as the sender, or turn off Sign/Encrypt.'
      sending = false
      return
    }

    const content = messageBody()
    if (!pgp.encrypt && !plainAllowed && holdsDecrypted(content.body)) {
      unprotected = 'send'
      sending = false
      return
    }
    const files = outgoingAttachments()
    const message: Record<string, unknown> = {
      to,
      cc,
      bcc,
      subject: subjectInput,
      ...content,
      ...sender(),
      scheduled: getState().composeScheduled,
      sendId,
      ...(attemptedAt ? { attemptedAt } : {}),
      ...(resend ? { resend } : {})
    }
    if (files.length) message.attachments = files
    if (usePgp) message[method] = pgp
    const undoDelay = undoDelayFor(get(preferences), { pgp: usePgp, scheduled: !!getState().composeScheduled })
    if (undoDelay !== null && navigator.onLine) message.undoDelay = undoDelay

    const done = () => {
      clearCompose()
      setComposing(false)
      onClose()
    }
    try {
      let res: Response
      const triedBefore = attemptedAt
      attemptedAt ??= new Date().toISOString()
      try {
        res = await apiFetch('/api/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...accountHeaders(account) },
          body: JSON.stringify(message)
        })
      } catch (err) {
        if (navigator.onLine || usePgp) throw err
        const queued: Parameters<typeof addQueuedMessage>[0] = {
          to, cc, bcc,
          subject: subjectInput,
          ...content,
          ...sender(),
          scheduled: getState().composeScheduled,
          ...(account ? { account } : {}),
          sendId,
          attemptedAt,
          createdAt: new Date().toISOString()
        }
        if (files.length) queued.attachments = files
        if (draft?.draftSaveId) queued.draftSaveId = draft.draftSaveId
        try {
          await addQueuedMessage(queued)
        } catch (qerr) {
          sendError = 'You are offline and the message could not be queued: ' + (qerr instanceof Error ? qerr.message : String(qerr))
          return
        }
        await settleSource()
        done()
        return
      }
      const data = await res.json().catch(() => ({ error: `${res.status} ${res.statusText}`.trim(), incomplete: true }))
      if (!data.success && !data.incomplete && !isUnsure(data.code)) attemptedAt = triedBefore
      if (res.ok && data.success) {
        if (draft?.uid || draft?.draftSaveId) await discardAfterSend()
        if (Array.isArray(data.bccFailed) && data.bccFailed.length) {
          alert('The message was sent, but the encrypted copy to these Bcc recipients failed: ' + data.bccFailed.join(', '))
        }
        await settleSource()
        const rejected = Array.isArray(data.rejected) ? data.rejected.filter((r: unknown) => typeof r === 'string') : []
        if (typeof data.scheduledId === 'string' && typeof message.undoDelay === 'number') {
          onSent?.({ undo: { id: data.scheduledId, seconds: message.undoDelay, subject: subjectInput, ...(account ? { account } : {}) } })
        } else if (data.queued === true) onSent?.({ queued: true })
        else onSent?.(rejected.length ? { rejected } : undefined)
        done()
      } else if (isUnsure(data.code)) {
        unsure = { code: data.code, text: data.error || 'This message may already have been sent.', plainAllowed }
      } else if (isLockedAnswer(res.status, data.code)) {
        pgpAskPass = true
      } else sendError = 'Could not send: ' + (data.error || `server answered ${res.status}`)
    } catch (err) {
      sendError = 'Could not send: ' + (err instanceof Error ? err.message : String(err))
    } finally {
      sending = false
    }
  }

  let settled = false
  onMount(() => () => {
    if (!settled && draft?.outboxId !== undefined) void holdQueuedMessage(draft.outboxId, false).catch((err) => {
      alert('The message stays in Unsent messages, but it could not be marked as closed: ' + (err instanceof Error ? err.message : String(err)))
    })
  })
  async function settleSource() {
    settled = true
    if (!draft) return
    try {
      if (draft.outboxId !== undefined) await discardQueuedMessage(draft.outboxId, 'replaced')
      if (draft.scheduledId) await MailAPI.cancelScheduled(draft.scheduledId, account || undefined).catch((err) => {
        if (!(err instanceof ApiError && err.status === 404)) throw err
      })
    } catch (err) {
      alert('The new version was kept, but the old one could not be removed: ' + (err instanceof Error ? err.message : String(err)))
    }
  }

  let savingDraft = $state(false)
  let lostSaves: string[] = []

  const handleSaveDraft = () => saveDraft(false)

  async function saveDraft(plainAllowed: boolean) {
    if (savingDraft || sending || discarding) return
    const content = messageBody()
    if (!plainAllowed && holdsDecrypted(content.body)) {
      unprotected = 'draft'
      return
    }
    savingDraft = true
    const payload: Record<string, unknown> = {
      to: parseRecipients(toValue),
      cc: parseRecipients(ccValue),
      bcc: parseRecipients(bccValue),
      subject: subjectInput,
      ...content,
      ...sender()
    }
    if (attachments.length) payload.attachments = outgoingAttachments()
    if (draft?.uid) payload.replaceUid = draft.uid
    const saveId = newSendId()
    payload.saveId = saveId
    const earlier = draft?.draftSaveId ? [draft.draftSaveId, ...lostSaves.slice(-19)] : lostSaves.slice(-20)
    if (earlier.length) payload.replaceSaves = earlier
    try {
      const data = await MailAPI.saveDraft(payload, account || undefined).catch((err) => {
        lostSaves = [...lostSaves, saveId]
        throw err
      })
      await settleSource()
      if (data.queued === true) onDraftSaved?.(data.folder, true)
      else onDraftSaved?.(data.folder)
      clearCompose()
      setComposing(false)
      onClose()
    } catch (err) {
      alert('Failed to save draft: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      savingDraft = false
    }
  }

  function handleSchedule() {
    if (!scheduleDate || !scheduleTime) {
      scheduleError = 'Pick both a date and a time to schedule'
      return
    }
    const date = new Date(`${scheduleDate}T${scheduleTime}`)
    if (Number.isNaN(date.getTime())) {
      scheduleError = 'That date and time don\u2019t combine into a real moment'
      return
    }
    scheduleError = null
    setComposeScheduled(date.toISOString())
    showSchedule = false
  }

  function pad2(n: number): string { return String(n).padStart(2, '0') }
  function localDateStr(d: Date): string {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
  }
  function localTimeStr(d: Date): string {
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  }
  function prefillSchedule(label: string) {
    const target = new Date()
    if (label === '30m') target.setTime(target.getTime() + 30 * 60 * 1000)
    else if (label === '1d') target.setDate(target.getDate() + 1)
    else if (label === '1w') target.setDate(target.getDate() + 7)
    else if (label === '1m') target.setMonth(target.getMonth() + 1)
    scheduleDate = localDateStr(target)
    scheduleTime = localTimeStr(target)
    scheduleError = null
  }

  function toggleSchedulePanel() {
    showSchedule = !showSchedule
    scheduleError = null
    if (showSchedule && (!scheduleDate || !scheduleTime)) {
      prefillSchedule('30m')
    }
  }

  async function handleAttach(e: Event) {
    const input = e.target as HTMLInputElement
    if (!input.files) return
    let lastError: string | null = null
    for (const f of Array.from(input.files)) {
      try {
        attachments.push(await fileToAttachment(f))
      } catch (err) {
        lastError = err instanceof AttachmentTooLargeError
          ? err.message
          : `Could not attach ${f.name}: ${err instanceof Error ? err.message : String(err)}`
      }
    }
    attachmentError = lastError
    input.value = ''
  }

  function removeAttachment(index: number) {
    attachments.splice(index, 1)
  }

  function onCloseBack(e: MouseEvent) {
    if (e.target === e.currentTarget) requestClose()
  }

  onMount(() => {
    if (rich) editor.innerHTML = bodyHtml
    pristine = snapshot()
    if (!draft) void seedBody()
    else seeded = true
    window.addEventListener('keydown', handleKeyDown)
    if (mode === 'reply' && !rich) plain.focus()
    else (document.querySelector<HTMLElement>('.modal.compose input.ra-input') ?? plain)?.focus()
    return () => window.removeEventListener('keydown', handleKeyDown)
  })
  const spell = $derived(spellAttrs($preferences))

  let grammarHints = $state<GrammarHint[]>([])
  let grammarBusy = $state(false)
  let grammarChecked = $state(false)
  let grammarNotice = $state('')
  let grammarDown = false
  let grammarRun = 0
  async function checkGrammar(automatic: boolean) {
    if (!$preferences.grammarCheck) return
    if (automatic && (grammarDown || !bodyInput.trim())) return
    const run = ++grammarRun
    grammarBusy = true
    const result = await runGrammarCheck(bodyInput, $preferences.spellLang)
    if (run !== grammarRun) return
    grammarBusy = false
    if (result.ok) {
      grammarDown = false
      grammarNotice = ''
      grammarHints = result.hints
      grammarChecked = true
    } else {
      grammarDown = result.unreachable
      grammarHints = []
      grammarChecked = false
      grammarNotice = result.unreachable
        ? `Grammar hints are paused: ${result.message}. Writing and sending are not affected.`
        : `Grammar check failed: ${result.message}`
    }
  }
</script>

<svelte:document onselectionchange={rememberRange} />

<div class="modal-back lp-backdrop" onclick={onCloseBack} role="presentation">
<div class="modal compose lp-dialog" role="dialog" aria-modal="true" aria-label="Compose message" tabindex="-1">
  <div class="compose-header">
    <h2 class="compose-title">
      {#if draft}Edit Draft{:else if $store.composeReplyTo}Reply{:else if $store.composeForward}Forward{:else}New Message{/if}
    </h2>
    <button class="close-btn" onclick={requestClose} aria-label="Close compose (Esc)"><Icon name="close" /></button>
  </div>

  <div class="compose-body">
    {#if lostSender}
      <p class="sender-gone" role="status">{lostSender} is no longer a sender address of this account. The account address is used.</p>
    {/if}
    {#if senders.length > 1}
      <div class="field-row">
        <label class="field-label" for="compose-from">From</label>
        <div class="field-control">
          <select id="compose-from" value={chosenSender() ?? senderAccount?.email} onchange={(e) => { pickedFrom = e.currentTarget.value }}>
            {#each senders as address (address)}<option value={address}>{address}</option>{/each}
          </select>
        </div>
      </div>
    {/if}
    <div class="field-row">
      <label class="field-label" for="compose-to">To</label>
      <div class="field-control">
        <RecipientAutocomplete id="compose-to" bind:value={() => toValue, (v) => { toValue = v; recheckPgp() }} placeholder="recipient@example.com" maxSuggestions={8} />
      </div>
    </div>

    {#if showCc}
      <div class="field-row">
        <label class="field-label" for="compose-cc">Cc</label>
        <div class="field-control">
          <RecipientAutocomplete id="compose-cc" bind:value={() => ccValue, (v) => { ccValue = v; recheckPgp() }} placeholder="recipient@example.com" maxSuggestions={8} />
        </div>
      </div>
    {/if}

    {#if showBcc}
      <div class="field-row">
        <label class="field-label" for="compose-bcc">Bcc</label>
        <div class="field-control">
          <RecipientAutocomplete id="compose-bcc" bind:value={() => bccValue, (v) => { bccValue = v; recheckPgp() }} placeholder="recipient@example.com" maxSuggestions={8} />
        </div>
      </div>
    {/if}

    <div class="field-row">
      <span class="field-label">&nbsp;</span>
      <div class="field-actions">
        <button type="button" class="text-btn" onclick={() => showCc = !showCc}>
          {#if showCc}Hide Cc{:else}Add Cc{/if}
        </button>
        <button type="button" class="text-btn" onclick={() => showBcc = !showBcc}>
          {#if showBcc}Hide Bcc{:else}Add Bcc{/if}
        </button>
      </div>
    </div>

    <div class="field-row">
      <label class="field-label" for="compose-subject">Subject</label>
      <div class="field-control">
        <input id="compose-subject"
          type="text"
          bind:value={subjectInput}
          oninput={() => setComposeSubject(subjectInput)}
          placeholder="Subject"
          spellcheck={spell.spellcheck}
          lang={spell.lang}
        />
      </div>
    </div>

    <div class="compose-editor">
      <FormatBar onFormat={format} onLinkStart={linkRange} onLinkCancel={leaveLink} onLink={link} />
      {#if rich}
        <div
          id="compose-body" class="rich" contenteditable="true" role="textbox"
          aria-label="Message body" aria-multiline="true" tabindex="0"
          data-seeded={seeded ? 'true' : undefined}
          bind:this={editor}
          onpaste={paste} oninput={updateRich} ondrop={(e) => e.preventDefault()}
          spellcheck={spell.spellcheck} lang={spell.lang}
          onblur={() => checkGrammar(true)}
        ></div>
      {:else}
        <textarea
          bind:this={plain}
          onpaste={paste}
          id="compose-body"
          data-seeded={seeded ? 'true' : undefined}
          bind:value={bodyInput}
          oninput={(event) => setComposeBody(event.currentTarget.value)}
          placeholder="Write your message..."
          rows="8"
          spellcheck={spell.spellcheck}
          lang={spell.lang}
          onblur={() => checkGrammar(true)}
        ></textarea>
      {/if}
      {#if $preferences.grammarCheck}
        <div class="grammar" data-testid="grammar">
          <div class="grammar-bar">
            <button type="button" class="text-btn" disabled={grammarBusy} onclick={() => checkGrammar(false)}>{grammarBusy ? 'Checking grammar…' : 'Check grammar'}</button>
            {#if grammarNotice}
              <span class="grammar-notice" role="status" data-testid="grammar-notice">{grammarNotice}</span>
            {:else if grammarChecked && grammarHints.length === 0 && !grammarBusy}
              <span class="grammar-notice" role="status">No grammar hints.</span>
            {/if}
          </div>
          {#if grammarHints.length > 0}
            <ul class="grammar-hints" aria-label="Grammar hints">
              {#each grammarHints as h, i (i)}
                <li data-testid="grammar-hint"><q>{h.quote}</q> {h.message}{#if h.replacements.length > 0} <span class="grammar-fix">Try: {h.replacements.join(', ')}</span>{/if}</li>
              {/each}
            </ul>
          {/if}
        </div>
      {/if}
    </div>
  </div>

  {#if showSchedule}
    <div class="schedule-panel">
      <h3>Schedule Send</h3>
      <div class="schedule-quick">
        <button type="button" class="quick-btn" onclick={() => prefillSchedule('30m')}>+30 min</button>
        <button type="button" class="quick-btn" onclick={() => prefillSchedule('1d')}>+1 day</button>
        <button type="button" class="quick-btn" onclick={() => prefillSchedule('1w')}>+1 week</button>
        <button type="button" class="quick-btn" onclick={() => prefillSchedule('1m')}>+1 month</button>
      </div>
      <div class="schedule-row">
        <input type="date" aria-label="Schedule date" bind:value={scheduleDate} required />
        <input type="time" step="300" aria-label="Schedule time" bind:value={scheduleTime} required />
      </div>
      {#if scheduleError}
        <p class="schedule-error" role="alert">{scheduleError}</p>
      {/if}
      <div class="schedule-actions">
        <button type="button" class="btn-secondary" onclick={() => { showSchedule = false; scheduleError = null }}>Cancel</button>
        <button type="button" class="btn-primary" onclick={handleSchedule}>Schedule</button>
      </div>
    </div>
  {/if}

  {#if confirmClose}
    <div class="confirm-close" role="alertdialog" aria-modal="true" aria-labelledby="confirm-close-title">
      <p id="confirm-close-title">Save this message as a draft before closing?</p>
      <div class="confirm-actions">
        <button type="button" class="btn-secondary" onclick={() => { confirmClose = false }}>Keep Editing</button>
        <button type="button" class="btn-secondary danger" onclick={() => { confirmClose = false; void discard() }}>Discard</button>
        <button type="button" class="btn-primary" onclick={() => { confirmClose = false; void handleSaveDraft() }}>Save Draft</button>
      </div>
    </div>
  {/if}

  {#if pgpAskPass}
    <form class="pgp-pass" onsubmit={unlockAndSend}>
      <label for="compose-pgp-pass">{protection.lockedText(account)}</label>
      <div class="pgp-pass-row">
        <input id="compose-pgp-pass" type="password" autocomplete="off" {@attach focusOnMount} bind:value={pgpPassphrase} placeholder="Key passphrase" disabled={pgpUnlocking} />
        <button type="submit" class="btn-primary" disabled={pgpUnlocking || !pgpPassphrase}>{pgpUnlocking ? 'Unlocking…' : 'Unlock and send'}</button>
        <button type="button" class="btn-secondary" onclick={() => { pgpAskPass = false; pgpPassphrase = ''; pgpPassError = null }}>Cancel</button>
      </div>
      {#if pgpPassError}<p class="send-error" role="alert">{pgpPassError}</p>{/if}
    </form>
  {/if}

  <div class="compose-footer">
    <div class="footer-left">
      <label class="pgp-toggle" title={method === 'pgp' && ownPgp && !ownPgp.hasPrivateKey ? `Add your PGP key for ${account} in Settings → PGP to sign` : protection.signTitle}>
        <input type="checkbox" bind:checked={pgpSign} /> Sign
      </label>
      <label class="pgp-toggle" title={protection.encryptTitle}>
        <input type="checkbox" bind:checked={() => pgpEncrypt, (v) => { pgpEncrypt = v; encryptTouched = true; recheckPgp() }} /> Encrypt
      </label>
      {#if (hasCertificate || method === 'smime') && (pgpSign || pgpEncrypt)}
        <select class="pgp-method" aria-label="Sign and encrypt with" disabled={sending} value={method} onchange={(e) => chooseMethod(e.currentTarget.value === 'smime' ? 'smime' : 'pgp')}>
          <option value="pgp">OpenPGP</option>
          <option value="smime">S/MIME</option>
        </select>
      {/if}
      <button type="button" class="icon-btn" title="Attach file" aria-label="Attach file" onclick={() => attachFile?.click()}>
        <Icon name="attachment" />
      </button>
      <input type="file" multiple bind:this={attachFile} onchange={handleAttach} hidden />
      <div class="attachment-chips" class:empty={attachments.length === 0}>
        {#each attachments as att, i (att.filename + i)}
          <span class="attachment-chip" title="{att.contentType}">
            <span class="attachment-name">{att.filename}</span>
            <button type="button" class="attachment-remove" onclick={() => removeAttachment(i)} aria-label="Remove {att.filename}"><Icon name="close" size={12} /></button>
          </span>
        {/each}
      </div>
      {#if attachmentError}
        <span class="attachment-error">{attachmentError}</span>
      {/if}
      <button
        type="button"
        class="icon-btn"
        title="Schedule send"
        aria-label="Schedule send"
        class:active={showSchedule || $store.composeScheduled}
        onclick={toggleSchedulePanel}
      >
        <Icon name="schedule" />
      </button>
      {#if $store.composeScheduled}
        <span class="schedule-badge">
          Scheduled: {formatDateTime(new Date($store.composeScheduled))}
          <button type="button" aria-label="Clear scheduled time" onclick={() => setComposeScheduled(null)}><Icon name="close" size={12} /></button>
        </span>
      {/if}
    </div>
    {#if pgpEncrypt && searchNote}
      <p class="pgp-found" role="status">{searchNote}</p>
    {/if}
    {#if pgpEncrypt && pgpMissing.length}
      <p class="pgp-missing" data-testid="pgp-missing">{protection.missingLabel}: {pgpMissing.join(', ')}{#if method === 'smime'}. Leoposta learns it when you open a signed mail from them.{/if}
        {#if method === 'pgp' && $preferences.keyLookup}<button type="button" class="text-btn" disabled={searching} onclick={findKeys}>{searching ? 'Searching…' : 'Search online'}</button>{/if}
      </p>
    {/if}
    {#if sendError}
      <p class="send-error" role="alert">{sendError}</p>
    {/if}
    <div class="footer-right">
      <button type="button" class="btn-secondary" onclick={handleSaveDraft} disabled={savingDraft || sending || discarding}>Save Draft</button>
      <button
        type="button"
        class="btn-primary"
        onclick={handleSend}
        disabled={sending || savingDraft || discarding}
      >
        {#if sending}Sending…{:else}Send{/if}
      </button>
    </div>
  </div>
</div>
{#if unprotected}
  <Dialog label={unprotected === 'draft' ? 'Save decrypted text without encryption?' : 'Send decrypted text without encryption?'} onClose={() => { unprotected = null }}>
    <p>This message contains text or files of the encrypted mail you answer, in decrypted form. {unprotected === 'draft' ? 'Drafts are stored on the mail server without encryption.' : 'Encrypt is off, so everyone who carries the mail can read them.'}</p>
    <div class="confirm-actions">
      <button type="button" class="btn-secondary" onclick={() => { unprotected = null }}>Keep editing</button>
      <button type="button" class="btn-secondary danger" onclick={continueUnprotected}>{unprotected === 'draft' ? 'Save unencrypted' : 'Send unencrypted'}</button>
      <button type="button" class="btn-primary" onclick={removeDecrypted}>Remove quote</button>
    </div>
  </Dialog>
{/if}
{#if unsure}
  <Dialog label={unsure.code === 'already_sent' ? 'Send this version too?' : unsure.code === 'withdrawn' ? 'Send the cancelled message?' : 'Send this message again?'} onClose={() => { unsure = null }}>
    <p>{unsure.text}</p>
    <div class="confirm-actions">
      <button type="button" class="btn-secondary" onclick={() => { unsure = null }}>Keep editing</button>
      <button type="button" class="btn-secondary danger" onclick={confirmResend}>{unsure.code === 'withdrawn' ? 'Send anyway' : 'Send again'}</button>
    </div>
  </Dialog>
{/if}
{#if pending}
  <Dialog label="Format pasted Markdown?" onClose={() => { pending = null }}>
    <p>Apply the formatting or keep the original Markdown characters.</p>
    <div class="confirm-actions">
      <button type="button" class="btn-secondary" onclick={() => choosePaste(false)}>Paste as text</button>
      <button type="button" class="btn-primary" onclick={() => choosePaste(true)}>Format Markdown</button>
    </div>
  </Dialog>
{/if}
</div>

<style>
  .sender-gone { margin: 0; padding: 4px 16px; font-size: 12px; color: var(--color-text-secondary); }
  .pgp-found { margin: 0; padding: 4px 16px; font-size: 12px; color: var(--color-text-secondary); overflow-wrap: anywhere; }
  .pgp-toggle { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; color: var(--color-text); cursor: pointer; white-space: nowrap; }
  .pgp-method { font-size: 12px; padding: 2px 4px; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-bg); color: var(--color-text); }
  .pgp-missing { margin: 0; font-size: 12px; color: var(--color-star); }
  .pgp-pass { padding: 10px 20px; border-top: 1px solid var(--color-border); background: var(--color-surface); display: flex; flex-direction: column; gap: 6px; flex-shrink: 0; }
  .pgp-pass label { font-size: 13px; color: var(--color-text); }
  .pgp-pass-row { display: flex; gap: 8px; }
  .pgp-pass-row input { flex: 1; padding: 6px 10px; font-size: 13px; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-bg); color: var(--color-text); }
  .confirm-close {
    padding: 12px 20px;
    border-top: 1px solid var(--color-border);
    background: var(--color-surface);
    flex-shrink: 0;
  }
  .confirm-close p { margin: 0 0 8px; font-size: 13px; color: var(--color-text); }
  .confirm-actions { display: flex; gap: 8px; justify-content: flex-end; }
  .confirm-actions .danger { color: var(--color-danger); }
  .modal-back {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.4);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1000;
  }

  .modal.compose {
    width: min(560px, calc(100vw - 32px));
    height: min(720px, calc(100vh - 48px));
    height: min(720px, calc(100dvh - 48px));
    display: flex;
    flex-direction: column;
    background: var(--color-bg);
    border-radius: 14px;
    box-shadow: 0 18px 60px rgba(0, 0, 0, 0.35);
    border: 1px solid var(--color-border);
    overflow: hidden;
  }

  .compose-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 20px;
    border-bottom: 1px solid var(--color-border);
    flex-shrink: 0;
  }

  .compose-title {
    font-size: 16px;
    font-weight: 600;
    color: var(--color-text);
    margin: 0;
  }

  .close-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 44px;
    min-height: 44px;
    padding: 0;
    background: transparent;
    border: none;
    border-radius: var(--radius-sm);
    font-size: 16px;
    color: var(--color-text-secondary);
    cursor: pointer;
    transition: background var(--transition);
    box-sizing: border-box;
  }

  .close-btn:hover {
    background: var(--color-hover);
  }

  .compose-body {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow-y: auto;
    padding: 16px 20px;
  }

  .field-row {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: var(--ds-space-3);
    margin-bottom: var(--ds-space-2);
  }

  .field-label {
    width: 60px;
    font-size: var(--ds-font-size-md);
    line-height: var(--ds-line-height-normal);
    color: var(--color-text-secondary);
    text-align: right;
    flex-shrink: 0;
  }

  .field-control {
    flex: 1;
    min-width: 0;
  }

  .field-control input[type="text"],
  .field-control :global(input.ra-input) {
    display: block;
    width: 100%;
    margin: 0;
    padding: var(--ds-space-2) var(--ds-space-3);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    font-family: inherit;
    font-size: var(--ds-font-size-md);
    line-height: var(--ds-line-height-normal);
    color: var(--color-text);
    background: var(--color-bg-secondary);
    transition: border-color var(--transition);
  }

  .field-control input[type="text"]::placeholder,
  .field-control :global(input.ra-input::placeholder) {
    color: var(--color-text-secondary);
    opacity: 1;
  }

  .field-control input[type="text"]:focus,
  .field-control :global(input.ra-input:focus) {
    outline: none;
    border-color: var(--color-accent);
  }

  .field-actions {
    flex: 1;
    display: flex;
    gap: var(--ds-space-1);
    margin-left: 1px;
  }

  .text-btn {
    background: transparent;
    border: none;
    font-size: var(--ds-font-size-sm);
    color: var(--color-accent);
    cursor: pointer;
    padding: var(--ds-space-1) var(--ds-space-3);
    border-radius: var(--radius-sm);
    transition: background var(--transition);
  }

  .text-btn:hover {
    background: var(--color-hover);
  }

  .compose-editor {
    flex: 1 1 0;
    display: flex;
    flex-direction: column;
    min-height: calc(8 * 1.6 * 14px + 26px);
    margin-top: 12px;
  }

  .compose-editor textarea, .compose-editor .rich {
    flex: 1 1 0;
    min-height: 0;
    width: 100%;
    box-sizing: border-box;
    margin: 0;
    padding: 12px;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    font-size: 14px;
    line-height: 1.6;
    color: var(--color-text);
    background: var(--color-bg);
    resize: none;
    font-family: inherit;
  }

  .rich { overflow: auto; overflow-wrap: anywhere; }
  .rich :global(p) { margin: 0 0 1em; }
  .rich :global(ul), .rich :global(ol) { margin: 0 0 1em; padding-left: 1.5em; }
  .rich :global(ul) { list-style: disc; }
  .rich :global(ol) { list-style: decimal; }
  .rich :global(li > ul), .rich :global(li > ol) { margin-bottom: 0; }
  .rich :global(a) { color: var(--color-accent); text-decoration: underline; }
  .rich :global(blockquote) { margin: 0 0 0 .8ex; padding-left: 1ex; border-left: 2px solid var(--color-border); color: var(--color-text-secondary); }
  .rich :global(blockquote[style]) { border-left-color: var(--color-border) !important; }
  .rich :global(h1), .rich :global(h2), .rich :global(h3), .rich :global(h4), .rich :global(h5), .rich :global(h6) { margin: .8em 0 .4em; font-weight: bold; line-height: 1.25; }
  .rich :global(h1) { font-size: 1.5em; }
  .rich :global(h2) { font-size: 1.3em; }
  .rich :global(h3) { font-size: 1.15em; }
  .rich :global(pre) { white-space: pre-wrap; margin: 0 0 1em; font-family: ui-monospace, monospace; font-size: .92em; }
  .rich :global(code) { font-family: ui-monospace, monospace; font-size: .92em; }
  .rich :global(hr) { margin: 1em 0; border: 0; border-top: 1px solid var(--color-border); }
  .rich :global(table) { border-collapse: collapse; margin: 0 0 1em; }
  .rich :global(td), .rich :global(th) { border: 1px solid var(--color-border); padding: 3px 6px; text-align: left; }
  .compose-editor textarea:focus, .compose-editor .rich:focus {
    outline: none;
    border-color: var(--color-accent);
  }

  .grammar { flex: 0 0 auto; margin-top: 6px; font-size: 12px; color: var(--color-text-secondary); }
  .grammar-bar { display: flex; align-items: center; gap: 10px; }
  .grammar-hints { list-style: none; margin: 6px 0 0; padding: 0; max-height: 96px; overflow-y: auto; }
  .grammar-hints li { padding: 2px 0; }
  .grammar-hints q { color: var(--color-text); }
  .grammar-fix { color: var(--color-text); }

  .schedule-panel {
    padding: 16px 20px;
    background: var(--color-bg-secondary);
    border-top: 1px solid var(--color-border);
    flex-shrink: 0;
  }

  .schedule-panel h3 {
    font-size: 14px;
    font-weight: 600;
    margin: 0 0 12px;
    color: var(--color-text);
  }

  .schedule-row {
    display: flex;
    gap: 12px;
    margin-bottom: 12px;
  }

  .schedule-row input {
    padding: 8px 12px;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    font-size: 14px;
    color: var(--color-text);
    background: var(--color-bg);
  }

  .schedule-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }

  .schedule-error {
    margin: 0 0 10px;
    padding: 8px 10px;
    background: color-mix(in srgb, var(--color-danger) 8%, transparent);
    color: var(--color-danger);
    border: 1px solid color-mix(in srgb, var(--color-danger) 30%, transparent);
    border-radius: 6px;
    font-size: 13px;
  }

  .schedule-quick {
    display: flex;
    gap: 8px;
    margin-bottom: 10px;
  }

  .schedule-quick .quick-btn {
    padding: 5px 12px;
    background: transparent;
    border: 1px solid var(--color-border);
    border-radius: 16px;
    font-size: 12px;
    color: var(--color-text-secondary);
    cursor: pointer;
    transition: all var(--transition);
  }

  .schedule-quick .quick-btn:hover {
    background: var(--color-hover);
    color: var(--color-text);
  }

  .compose-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 20px;
    border-top: 1px solid var(--color-border);
    background: var(--color-bg-secondary);
    flex-shrink: 0;
    flex-wrap: wrap;
  }

  .footer-left {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    flex: 1;
    min-width: 0;
  }

  .attachment-chips {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    max-width: 40ch;
  }

  .attachment-chips.empty {
    display: none;
  }

  .attachment-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 8px;
    background: var(--color-selected);
    border: 1px solid var(--color-border);
    border-radius: 12px;
    font-size: 12px;
    color: var(--color-text);
    max-width: 24ch;
  }

  .attachment-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .attachment-remove {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    background: transparent;
    border: none;
    font-size: 10px;
    color: var(--color-text-secondary);
    cursor: pointer;
    padding: 0;
  }

  .attachment-remove:hover {
    color: var(--color-danger);
  }

  .attachment-error {
    color: var(--color-danger);
    font-size: 12px;
    max-width: 30ch;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .icon-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 44px;
    min-height: 44px;
    padding: 0;
    background: transparent;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    font-size: 16px;
    color: var(--color-text);
    cursor: pointer;
    transition: all var(--transition);
    box-sizing: border-box;
  }

  .icon-btn:hover {
    background: var(--color-hover);
  }

  .icon-btn.active {
    background: var(--color-selected);
    border-color: var(--color-accent);
  }

  .schedule-badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 8px;
    background: var(--color-selected);
    border-radius: 12px;
    font-size: 12px;
    color: var(--color-text);
  }

  .schedule-badge button {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    background: transparent;
    border: none;
    font-size: 8px;
    color: var(--color-text-secondary);
    cursor: pointer;
    padding: 0;
  }

  .schedule-badge button:hover {
    color: var(--color-danger);
  }

  .send-error {
    margin: 0 8px;
    color: var(--color-danger);
    font-size: 13px;
    flex: 1 1 100%;
    order: -1;
  }

  .footer-right {
    display: flex;
    gap: 8px;
  }

  .btn-secondary {
    padding: 8px 16px;
    background: transparent;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    font-size: 14px;
    color: var(--color-text);
    cursor: pointer;
    transition: all var(--transition);
  }

  .btn-secondary:hover {
    background: var(--color-hover);
  }

  .btn-primary {
    padding: 8px 16px;
    background: var(--color-accent);
    border: none;
    border-radius: var(--radius-sm);
    font-size: 14px;
    font-weight: 500;
    color: var(--color-on-accent);
    cursor: pointer;
    transition: background var(--transition);
  }

  .btn-primary:hover {
    background: var(--color-accent-hover);
  }

  .btn-primary:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
</style>
