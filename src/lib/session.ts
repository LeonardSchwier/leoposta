import { API_BASE, apiFetch, hasShellToken } from '../api'

export type SignInResult = 'ok' | 'wrong' | 'limited' | 'unreachable'

export function tokenFrom(text: string): string {
  const inLink = /#token=([^\s&#]+)/.exec(text)
  if (!inLink) return text.trim()
  try { return decodeURIComponent(inLink[1]) } catch { return '' }
}

export function takeLinkToken(): string {
  if (!location.hash.startsWith('#token=')) return ''
  const token = tokenFrom(location.hash)
  history.replaceState(history.state, '', location.pathname + location.search)
  return token
}

export async function signIn(token: string): Promise<SignInResult> {
  if (!/^[\x21-\x7e]+$/.test(token)) return 'wrong'
  try {
    const res = await apiFetch(`${API_BASE}/api/session`, { method: 'POST', headers: { 'x-leoposta-token': token } })
    return res.ok ? 'ok' : res.status === 429 ? 'limited' : 'wrong'
  } catch {
    return 'unreachable'
  }
}

export async function hasSession(): Promise<boolean> {
  if (hasShellToken) return true
  const token = takeLinkToken()
  if (token && await signIn(token) === 'ok') return true
  try {
    const { status } = await apiFetch(`${API_BASE}/api/session`)
    return status !== 401 && status !== 429
  } catch {
    return true
  }
}
