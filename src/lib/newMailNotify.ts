import { writable } from 'svelte/store'
import { tauriInvoke } from './shell'

export const newMailSwitch = writable(false)

export interface NewMailEvent {
  account: string
  folder: string
  count: number
  messages: { uid: number, from: string, subject: string }[]
}

export interface NewMailNotification {
  title: string
  body: string
  tag: string
}

export interface NotifyDeps {
  openStream: (onEvent: (event: NewMailEvent) => void) => () => void
  show: (notification: NewMailNotification, onClick: () => void) => void
  open: (account: string, folder: string) => void
}

export function notificationsFor(event: NewMailEvent): NewMailNotification[] {
  const tag = (uid: number | undefined) => `${event.account}/${event.folder}/${uid ?? 0}`
  if (event.count > event.messages.length) {
    return [{ title: `${event.count} new messages`, body: event.account, tag: tag(event.messages.at(-1)?.uid) }]
  }
  return event.messages.map((m) => ({ title: m.from || event.account, body: m.subject || '(no subject)', tag: tag(m.uid) }))
}

export function createNewMailNotifier(deps: NotifyDeps) {
  let close: (() => void) | null = null
  let generation = 0
  return {
    apply(enabled: boolean) {
      if (enabled === (close !== null)) return
      generation++
      if (!enabled) {
        close?.()
        close = null
        return
      }
      const mine = generation
      close = deps.openStream((event) => {
        if (mine !== generation) return
        for (const notification of notificationsFor(event)) deps.show(notification, () => deps.open(event.account, event.folder))
      })
    }
  }
}

export function openNewMailStream(url: string): (onEvent: (event: NewMailEvent) => void) => () => void {
  return (onEvent) => {
    const source = new EventSource(url)
    source.addEventListener('new-mail', (e) => {
      try {
        onEvent(JSON.parse((e as MessageEvent).data) as NewMailEvent)
      } catch (err) {
        console.warn('[leoposta] unreadable new-mail event:', err)
      }
    })
    return () => source.close()
  }
}

export async function askNotificationPermission(win: Window = window): Promise<'granted' | 'denied' | 'unsupported'> {
  if (tauriInvoke(win)) return 'granted'
  if (!('Notification' in win)) return 'unsupported'
  return (await window.Notification.requestPermission()) === 'granted' ? 'granted' : 'denied'
}

export function showNotification(n: NewMailNotification, onClick: () => void, win: Window = window): void {
  const invoke = tauriInvoke(win)
  if (invoke) {
    void invoke('notify', { title: n.title, body: n.body }).catch((err: unknown) => console.warn('[leoposta] notification failed:', err))
    return
  }
  if (!('Notification' in win) || window.Notification.permission !== 'granted') return
  const shown = new window.Notification(n.title, { body: n.body, tag: n.tag })
  shown.onclick = () => {
    window.focus()
    shown.close()
    onClick()
  }
}
