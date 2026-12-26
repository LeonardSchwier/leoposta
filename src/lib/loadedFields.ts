export const LOADED_KEYS = [
  'body', 'bodyHtml', 'pgp', 'attachments', 'cc', 'bcc',
  'replyTo', 'messageId', 'references', 'unsubscribe', 'auth', 'invitation', 'events', 'bodyLoaded',
] as const

export type LoadedKey = typeof LOADED_KEYS[number]
