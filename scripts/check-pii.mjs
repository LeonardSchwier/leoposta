#!/usr/bin/env node
// No personal data and no credentials in anything committed (AGENTS.md,
// quality gate 8). This repository is public. gitleaks and semgrep find
// secrets, not personal data, so this check looks for:
//   - e-mail addresses outside reserved fictional domains (RFC 2606/6761:
//     .test .example .invalid .localhost, example.com/.org/.net) and the
//     GitHub noreply addresses used for commit metadata;
//   - mail and DAV host names (imap. smtp. mail. dav. caldav. ...) outside
//     those domains;
//   - private keys with key material in them;
//   - the owner's real identifiers (name, addresses, hosts, provider), one
//     per line, from the environment variable PII_DENYLIST (a CI secret) and
//     from ~/.config/leoposta/pii-denylist (outside the repository, for the
//     git hooks). So the list itself is never public. A match is reported by
//     file and line, never by value.
//
//   node scripts/check-pii.mjs                  every tracked file (CI)
//   node scripts/check-pii.mjs --staged         lines added in the staged diff (pre-commit hook)
//   node scripts/check-pii.mjs --message FILE   a commit message (commit-msg hook)
//   node scripts/check-pii.mjs --range A..B     also the messages and authors of those commits
//
// Fictional sample values are the way to write fixtures and docs:
// erika@example.test, "Erika Muster", imap.example.test, dav.example.test.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const RESERVED_TLDS = ['test', 'example', 'invalid', 'localhost']
const RESERVED_DOMAINS = ['example.com', 'example.org', 'example.net']
// Commit metadata: GitHub's no-reply addresses (authors, bots, web commits),
// Dependabot's sign-off, and the Co-Authored-By trailers of AI coding tools.
const METADATA_ADDRESSES = [/^[^@]+@users\.noreply\.github\.com$/i, /^noreply@github\.com$/i, /^support@github\.com$/i, /^noreply@anthropic\.com$/i, /^vibe@mistral\.ai$/i]
// "logo@2x.png": an image name, not an address.
const FILE_TLDS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'avif'])
// Lockfiles name package authors and registries; binaries are not text.
const SKIP = [/(^|\/)package-lock\.json$/, /(^|\/)Cargo\.lock$/, /\.(png|jpe?g|gif|webp|ico|icns|woff2?|ttf|otf|pdf|zip|gz|wasm)$/i, /^scripts\/check-pii(\.test)?\.(m?js)$/]

// A domain ends in a letters-only TLD ("pkg@6.2.7" is a version, not an address).
// The local part starts where a run of address characters starts (the
// lookbehind): otherwise every position of a long run is tried again (quadratic).
const EMAIL = /(?<![A-Za-z0-9._%+\-[\]])[A-Za-z0-9._%+\-[\]]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,24})\b/g
const HOST = /\b(?:imap|imaps|smtp|smtps|mail|webmail|mx|pop|pop3|dav|caldav|carddav|webdav)\.((?:[a-z0-9-]+\.)*[a-z0-9-]+\.([a-z]{2,12}))\b(?![.(\w])/g
// Host names are told from code ("mail.text.length", "dav.test.js") by their
// last label: a top-level domain, not a file extension or a property.
const GENERIC_TLDS = new Set(['com', 'org', 'net', 'edu', 'gov', 'info', 'biz', 'io', 'app', 'dev', 'email', 'mail', 'cloud', 'online', 'xyz', 'site', 'tech', 'me', 'name', 'pro', 'mobi', 'eu', 'one', 'host', 'systems', 'services', 'network'])
const NOT_TLDS = new Set(['js', 'ts', 'md', 'rs', 'py', 'sh', 'so', 'cc', 'hh', 'pl', 'rb', 'go', 'cs', 'fs', 'gz', 'ps', 'mk'])
const looksLikeTld = (t) => GENERIC_TLDS.has(t) || (t.length === 2 && !NOT_TLDS.has(t)) || RESERVED_TLDS.includes(t)
// The body is what lies before the END line, or (a key cut off in a paste)
// the next 15 lines; never the rest of the file.
const PRIVATE_KEY = /-----BEGIN ([A-Z0-9 ]*)PRIVATE KEY( BLOCK)?-----((?:(?!-----END )[^\n]*\n?){0,15})/g

function isFictionalDomain(domain) {
  const d = domain.toLowerCase().replace(/\.$/, '')
  const tld = d.split('.').pop()
  if (RESERVED_TLDS.includes(tld)) return true
  return RESERVED_DOMAINS.some((r) => d === r || d.endsWith('.' + r))
}

export function isFictionalEmail(address) {
  if (METADATA_ADDRESSES.some((re) => re.test(address))) return true
  return isFictionalDomain(address.slice(address.lastIndexOf('@') + 1))
}

/** Problems in one text: [{ file, line, kind, detail }]. */
export function findProblems(file, text, { deny = [] } = {}) {
  const out = []
  const lineOf = (index) => text.slice(0, index).split('\n').length
  for (const m of text.matchAll(EMAIL)) {
    const tld = m[1].split('.').pop().toLowerCase()
    if (FILE_TLDS.has(tld)) continue
    if (!isFictionalEmail(m[0])) out.push({ file, line: lineOf(m.index), kind: 'email', detail: `address on a real domain (${m[1]}); use e.g. erika@example.test` })
  }
  for (const m of text.matchAll(HOST)) {
    if (!looksLikeTld(m[2])) continue
    if (!isFictionalDomain(m[1])) out.push({ file, line: lineOf(m.index), kind: 'host', detail: `mail/DAV host on a real domain (${m[0]}); use e.g. imap.example.test` })
  }
  for (const m of text.matchAll(PRIVATE_KEY)) {
    // Key material: a line that is all base64 (armor lines are 64 or 76 long).
    if (m[3].split('\n').some((l) => /^[A-Za-z0-9+/=]{40,}$/.test(l.trim()))) {
      out.push({ file, line: lineOf(m.index), kind: 'private-key', detail: 'a private key with key material' })
    }
  }
  const needles = deny.map((d) => d.trim().toLowerCase()).filter(Boolean)
  if (needles.length) {
    text.split('\n').forEach((l, i) => {
      const low = l.toLowerCase()
      if (needles.some((n) => low.includes(n))) out.push({ file, line: i + 1, kind: 'denylist', detail: 'an entry of PII_DENYLIST (value not shown)' })
    })
  }
  return out
}

/** Denylist entries from the environment and the local file ('#' comments). */
export function parseDenylist(envText, fileText) {
  return [envText, fileText]
    .flatMap((t) => (typeof t === 'string' ? t.split(/\r?\n/) : []))
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
}

function localDenylistFile() {
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
  try { return readFileSync(path.join(base, 'leoposta', 'pii-denylist'), 'utf8') } catch { return undefined }
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })

function trackedFiles() {
  return git('ls-files', '-z').split('\0').filter((f) => f && !SKIP.some((re) => re.test(f)))
}

/** Added lines of the staged diff, per file (pre-commit: only what is new). */
function stagedAdditions() {
  const files = new Map()
  let current = null
  for (const l of git('diff', '--cached', '--unified=0', '--no-color', '--diff-filter=ACMR').split('\n')) {
    if (l.startsWith('+++ ')) { current = l.slice(4).replace(/^b\//, ''); continue }
    if (current && !SKIP.some((re) => re.test(current)) && l.startsWith('+') && !l.startsWith('+++')) {
      files.set(current, (files.get(current) || '') + l.slice(1) + '\n')
    }
  }
  return files
}

function main(argv) {
  const deny = parseDenylist(process.env.PII_DENYLIST, localDenylistFile())
  const problems = []
  const msg = argv.indexOf('--message')
  if (msg !== -1) {
    problems.push(...findProblems('commit message', readFileSync(argv[msg + 1], 'utf8').replace(/^#.*$/gm, ''), { deny }))
  } else if (argv.includes('--staged')) {
    for (const [file, text] of stagedAdditions()) problems.push(...findProblems(file, text, { deny }))
  } else {
    for (const file of trackedFiles()) {
      let text
      try { text = readFileSync(file, 'utf8') } catch { continue } // deleted in the work tree
      if (text.includes('\0')) continue // binary
      problems.push(...findProblems(file, text, { deny }))
    }
  }
  const r = argv.indexOf('--range')
  if (r !== -1 && argv[r + 1]) {
    const range = argv[r + 1]
    const log = git('log', '--format=%H%x00%an <%ae>%x00%cn <%ce>%x00%B%x01', range)
    for (const entry of log.split('\x01')) {
      const [sha, author, committer, body] = entry.replace(/^\n/, '').split('\0')
      if (!sha) continue
      problems.push(...findProblems(`commit ${sha.slice(0, 9)} (author/committer)`, `${author}\n${committer}`, { deny }))
      problems.push(...findProblems(`commit ${sha.slice(0, 9)} (message)`, body || '', { deny }))
    }
  }
  if (problems.length === 0) {
    console.log('check-pii: no personal data or credentials found')
    return 0
  }
  console.error(`check-pii: ${problems.length} problem(s). This repository is public: use fictional values (AGENTS.md, quality gate 8).`)
  for (const p of problems) console.error(`  ${p.file}:${p.line}  [${p.kind}] ${p.detail}`)
  return 1
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) process.exit(main(process.argv.slice(2)))
