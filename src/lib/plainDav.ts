export function plainDavOrigin(value: string): string {
  let url: URL
  try { url = new URL(value.trim()) } catch { return '' }
  if (url.protocol !== 'http:') return ''
  const host = url.hostname
  const local = host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(host)
  return local ? '' : url.origin
}
