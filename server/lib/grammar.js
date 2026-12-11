export const GRAMMAR_HOST = '127.0.0.1'
export const DEFAULT_GRAMMAR_PORT = 8081
export const MAX_GRAMMAR_TEXT = 20000
export const GRAMMAR_TIMEOUT_MS = 5000
const MAX_ANSWER_BYTES = 1024 * 1024
const MAX_MATCHES = 100
const MAX_REPLACEMENTS = 5
const LANGUAGES = { auto: 'auto', de: 'de-DE', en: 'en-US' }

export function validGrammarPort(v) {
  return Number.isInteger(v) && v >= 1024 && v <= 65535
}

export function grammarEndpoint(port) {
  if (!validGrammarPort(port)) throw new Error('Invalid LanguageTool port')
  const url = new URL(`http://${GRAMMAR_HOST}:${port}/v2/check`)
  if (url.hostname !== GRAMMAR_HOST || url.username || url.password || url.port !== String(port)) throw new Error('Invalid LanguageTool address')
  return url
}

export function grammarRequest(text, lang) {
  if (typeof text !== 'string') throw new Error('Text must be a string')
  const language = LANGUAGES[lang] || LANGUAGES.auto
  return {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ text, language }).toString(),
    redirect: 'error',
  }
}

export function mapGrammarAnswer(answer, textLength) {
  if (!answer || typeof answer !== 'object' || !Array.isArray(answer.matches)) throw new Error('Unexpected answer from LanguageTool')
  const out = []
  for (const m of answer.matches) {
    if (!m || typeof m !== 'object') continue
    const { offset, length, message } = m
    if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length < 0 || offset + length > textLength) continue
    if (typeof message !== 'string' || !message) continue
    const replacements = Array.isArray(m.replacements)
      ? m.replacements.map((r) => (r && typeof r.value === 'string' ? r.value : '')).filter(Boolean).slice(0, MAX_REPLACEMENTS)
      : []
    out.push({ offset, length, message: message.slice(0, 500), replacements, rule: typeof m.rule?.id === 'string' ? m.rule.id : '' })
    if (out.length >= MAX_MATCHES) break
  }
  return out
}

export class GrammarError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

async function readLimited(res) {
  const reader = res.body.getReader()
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > MAX_ANSWER_BYTES) {
      await reader.cancel()
      throw new GrammarError('LanguageTool answered with too much data', 502)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export async function checkGrammar({ text, lang, port, fetchImpl = fetch, timeoutMs = GRAMMAR_TIMEOUT_MS }) {
  const url = grammarEndpoint(port)
  const where = `${GRAMMAR_HOST}:${port}`
  let res
  try {
    res = await fetchImpl(url, { ...grammarRequest(text, lang), signal: AbortSignal.timeout(timeoutMs) })
  } catch (e) {
    if (e && e.name === 'TimeoutError') throw new GrammarError(`LanguageTool on ${where} did not answer in time`, 504)
    throw new GrammarError(`No LanguageTool server is running on ${where}`, 503)
  }
  if (!res.ok) {
    await res.body?.cancel()
    throw new GrammarError(`LanguageTool on ${where} answered with an error (${res.status})`, 502)
  }
  let answer
  try {
    answer = JSON.parse(await readLimited(res))
  } catch (e) {
    if (e instanceof GrammarError) throw e
    throw new GrammarError(`LanguageTool on ${where} sent an answer this app cannot read`, 502)
  }
  try {
    return mapGrammarAnswer(answer, text.length)
  } catch {
    throw new GrammarError(`LanguageTool on ${where} sent an answer this app cannot read`, 502)
  }
}
