const files = import.meta.glob(['../assets/icons/adwaita/*-symbolic.svg', '../assets/icons/gnome-idk/*.svg'], {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>

export const ICONS = {
  close: 'adwaita/window-close-symbolic',
  minimize: 'adwaita/window-minimize-symbolic',
  maximize: 'adwaita/window-maximize-symbolic',
  restore: 'adwaita/window-restore-symbolic',
  menu: 'adwaita/open-menu-symbolic',
  compose: 'adwaita/mail-message-new-symbolic',
  send: 'adwaita/mail-send-symbolic',
  reply: 'adwaita/mail-reply-sender-symbolic',
  'reply-all': 'adwaita/mail-reply-all-symbolic',
  forward: 'adwaita/mail-forward-symbolic',
  junk: 'adwaita/mail-mark-junk-symbolic',
  trash: 'adwaita/user-trash-symbolic',
  folder: 'adwaita/folder-symbolic',
  edit: 'adwaita/document-edit-symbolic',
  search: 'adwaita/system-search-symbolic',
  more: 'adwaita/view-more-symbolic',
  sidebar: 'adwaita/sidebar-show-symbolic',
  back: 'adwaita/go-previous-symbolic',
  next: 'adwaita/go-next-symbolic',
  dropdown: 'adwaita/pan-down-symbolic',
  add: 'adwaita/list-add-symbolic',
  expander: 'adwaita/pan-end-symbolic',
  starred: 'adwaita/starred-symbolic',
  unstarred: 'adwaita/non-starred-symbolic',
  attachment: 'adwaita/mail-attachment-symbolic',
  unread: 'adwaita/mail-unread-symbolic',
  read: 'adwaita/mail-read-symbolic',
  warning: 'adwaita/dialog-warning-symbolic',
  offline: 'adwaita/network-offline-symbolic',
  secure: 'adwaita/channel-secure-symbolic',
  general: 'adwaita/preferences-system-symbolic',
  accounts: 'adwaita/avatar-default-symbolic',
  rules: 'adwaita/view-list-bullet-symbolic',
  calendar: 'adwaita/x-office-calendar-symbolic',
  contacts: 'adwaita/x-office-address-book-symbolic',
  scheduled: 'adwaita/document-open-recent-symbolic',
  inbox: 'gnome-idk/inbox',
  archive: 'gnome-idk/box',
  outbox: 'gnome-idk/archive-extract',
} as const

export type IconName = keyof typeof ICONS

export function iconUrl(name: IconName): string {
  return files[`../assets/icons/${ICONS[name]}.svg`] || ''
}
