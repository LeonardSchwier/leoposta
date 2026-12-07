const adwaita = import.meta.glob('../assets/icons/adwaita/*-symbolic.svg', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>

export const ICONS = {
  close: 'window-close',
  minimize: 'window-minimize',
  maximize: 'window-maximize',
  restore: 'window-restore',
  menu: 'open-menu',
  compose: 'mail-message-new',
  send: 'mail-send',
  reply: 'mail-reply-sender',
  'reply-all': 'mail-reply-all',
  forward: 'mail-forward',
  junk: 'mail-mark-junk',
  trash: 'user-trash',
  folder: 'folder',
  edit: 'document-edit',
  search: 'system-search',
  more: 'view-more',
  sidebar: 'sidebar-show',
  back: 'go-previous',
  dropdown: 'pan-down',
  starred: 'starred',
  unstarred: 'non-starred',
  attachment: 'mail-attachment',
  unread: 'mail-unread',
  warning: 'dialog-warning',
  offline: 'network-offline',
  secure: 'channel-secure',
} as const

export type IconName = keyof typeof ICONS

export function iconUrl(name: IconName): string {
  return adwaita[`../assets/icons/adwaita/${ICONS[name]}-symbolic.svg`] || ''
}
