export function accountHeaderValue(email: string): string {
  return /^[\x20-\x7e]*$/.test(email) && !email.startsWith('u8:') ? email : `u8:${encodeURIComponent(email)}`
}

export function accountHeaders(email?: string | null): Record<string, string> {
  return email ? { 'x-account': accountHeaderValue(email) } : {}
}
