#!/usr/bin/env node
'use strict'

const net = require('net')
const path = require('path')
const fs = require('fs')

const CRLF = Buffer.from('\r\n')
const LISTEN_HOST = '127.0.0.1'
const LISTEN_PORT = Number(process.env.IMAP_PORT || 1143)
const SEED_FILE = process.env.LEO_IMAP_SEED || path.join(__dirname, 'seed.json')

let seed
try {
  seed = JSON.parse(fs.readFileSync(SEED_FILE, 'utf-8'))
} catch (e) {
  throw new Error(`Cannot load seed at ${SEED_FILE}: ${e.message}`)
}
const FOLDERS = Object.fromEntries(seed.folders.map(f => [f.path, f]))
for (const f of Object.values(FOLDERS)) {
  f.mails = (seed.messages || []).filter(
    m => m.folder === f.path
  )
    .sort((a, b) => a.uid - b.uid)
    .map(m => ({
      uid: m.uid,
      seen: !!m.seen,
      flagged: !!m.flagged,
      date: new Date(m.date).toUTCString(),
      subject: m.subject,
      from: m.from,
      to: m.to,
      cc: m.cc || [],
      messageId: m.messageId || `<msg-${m.uid}@demo.example.com>`,
      inReplyTo: m.inReplyTo || '',
      html: m.html || '',
      text: m.text || '',
      attachments: m.attachments || [],
      source: buildRFC822(m)
    }))
  f.exists = f.mails.length
  f.recent = f.mails.filter(m => !m.seen).length
  f.unseen = f.recent
}

function internalDate (d) {
  const x = new Date(d)
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][x.getUTCMonth()]
  const p = n => String(n).padStart(2, '0')
  return `${p(x.getUTCDate())}-${mon}-${x.getUTCFullYear()} ${p(x.getUTCHours())}:${p(x.getUTCMinutes())}:${p(x.getUTCSeconds())} +0000`
}

function buildRFC822 (m) {
  const head = [
    `From: ${m.from.name} <${m.from.address}>`,
    `To: ${m.to.map(t => `${t.name} <${t.address}>`).join(', ')}`,
    m.subject ? `Subject: ${m.subject}` : null,
    m.messageId ? `Message-ID: ${m.messageId}` : null,
    m.inReplyTo ? `In-Reply-To: ${m.inReplyTo}` : null,
    m.date ? `Date: ${m.date}` : null
  ]
    .filter(Boolean)
    .join('\r\n')

  const parts = []
  if (m.html || m.text) {
    const boundary = 'leoposta-boundary-' + m.uid
    let b = ''
    b += `--${boundary}\r\n`
    b += `Content-Type: text/plain; charset="utf-8"\r\n\r\n${m.text}\r\n`
    if (m.html) {
      b += `--${boundary}\r\n`
      b += `Content-Type: text/html; charset="utf-8"\r\n\r\n${m.html}\r\n`
    }
    for (const at of m.attachments || []) {
      if (!at.filename) continue
      b += `--${boundary}\r\n`
      b += `Content-Type: ${at.contentType || 'application/octet-stream'}; name="${esc(at.filename)}"\r\n`
      b += `Content-Disposition: attachment; filename="${esc(at.filename)}"\r\n`
      b += `Content-Transfer-Encoding: base64\r\n\r\n${at.body}\r\n`
    }
    b += `--${boundary}--\r\n`
    return `${head}\r\nMIME-Version: 1.0\r\nContent-Type: multipart/alternative; boundary="${boundary}"\r\n\r\n${b}`
  }

  const ctype = m.html ? 'text/html' : 'text/plain'
  return (
    `${head}\r\nContent-Type: ${ctype}; charset="utf-8"\r\n\r\n` +
    (m.html || m.text)
  )
}
function esc (s) {
  return String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

const CAPABILITY =
  'IMAP4rev1 LOGIN-REFERRALS ID ' +
  'CHILDREN LITERAL+ SORT THROTTLED'
function log (connTag, level, msg) {
  const tag = connTag ? `[${connTag}] ` : ''
  process.stderr.write(`${new Date().toISOString()} ${tag}${level} ${msg}\n`)
}
function toBuf (s) {
  return Buffer.from(s, 'utf-8')
}
function q (s) {
  if (s == null) return 'NIL'
  s = String(s)
  if (/^[A-Za-z0-9 _+\-:;.()]+$/.test(s)) return `"${s}"`
  const n = Buffer.byteLength(s, 'utf-8')
  return `{${n}}\r\n${s}`
}
const nil = 'NIL'

function readLine (socket, buf, cb) {
  const idx = buf.indexOf(CRLF)
  if (idx !== -1) {
    const line = buf.slice(0, idx + 2)
    cb(line, buf.slice(idx + 2))
    return true
  }
  return false
}
function readN (socket, buf, n, cb) {
  if (buf.length >= n) {
    cb(buf.slice(0, n), buf.slice(n))
    return true
  }
  return false
}
function readLiteral (socket, buf, size, cb) {
  return readN(socket, buf, size + 2, (lit, rest) =>
    cb(lit.slice(0, size), rest)
  )
}

function startServer () {
  const srv = net.createServer(onConn)
  srv.listen(LISTEN_PORT, LISTEN_HOST, () =>
    log('', 'INFO', `dummy IMAP listening on ${LISTEN_HOST}:${LISTEN_PORT}`)
  )
  console.log(`DUMMY-IMAP on ${LISTEN_HOST}:${LISTEN_PORT}`)
  return srv
}

function onConn (socket) {
  let buf = Buffer.alloc(0)
  let tag = 'conn-' + (Math.floor(Math.random() * 1e6).toString(36))
  let currentFolder = null
  log(tag, 'INFO', 'client connected')

  socket.write(toBuf(`* OK dummy-IMAP ready\r\n`))

  function send (s) {
    socket.write(toBuf(s + '\r\n'))
  }
  function sendRaw (s) {
    socket.write(toBuf(s))
  }

  function parseCommand (buf, onResult) {
    const idx = buf.indexOf(CRLF)
    if (idx === -1) return null
    let i = 0
    const parts = []
    let literal = null
    const scan = (line) => {
      const out = []
      let i2 = 0
      while (i2 < line.length) {
        while (i2 < line.length && line[i2] === ' ') i2++
        if (i2 >= line.length) break
        if (line[i2] === '{') {
          let j = i2 + 1
          let n = 0
          while (j < line.length && line[j] >= '0' && line[j] <= '9') {
            n = n * 10 + (line.charCodeAt(j) - 48)
            j += 1
          }
          if (line[j] !== '}') return null
          return { literal: { size: n, pos: i2 }, rest: '', out }
        }
        let token = ''
        while (i2 < line.length && line[i2] !== ' ' && line[i2] !== '{') {
          token += line[i2++]
        }
        if (token.length) out.push(token)
      }
      return { literal: null, rest: '', out }
    }

    const result = scan(buf.toString('utf-8', 0, idx))
    if (!result) return null
    const rest = buf.slice(idx + 2)
    if (result.literal) {
      if (rest.length < result.literal.size + 2) return null
      const literalValue = rest.slice(0, result.literal.size).toString('utf-8')
      const newRest = rest.slice(result.literal.size + 2)
      return {
        tag: result.out[0] || '',
        parts: result.out,
        literalValue,
        literalKind: `idx`,
        newBuf: newRest
      }
    }
    return { tag: result.out[0] || '', parts: result.out, newBuf: rest }
  }

  function handle (cmd) {
    if (!cmd) return
    const first = (cmd.parts[1] || '').toUpperCase()
    log(tag, 'DEBUG', 'CMD ' + cmd.parts.slice(1).join(' '))
    switch (first) {
      case 'CAPABILITY':
        send('* CAPABILITY ' + CAPABILITY)
        send(`${cmd.tag} OK CAPABILITY OK`)
        break
      case 'LOGIN':
        log(tag, 'INFO', 'LOGIN user=' + cmd.parts[2])
        send(`${cmd.tag} OK LOGIN OK`)
        break
      case 'SELECT':
      case 'EXAMINE': {
        const name = dequote(cmd.parts[2])
        const f = FOLDERS[name]
        if (!f) {
          send(`${cmd.tag} NO unknown mailbox ${name}`)
          currentFolder = null
          break
        }
        currentFolder = f
        send(`* ${f.exists} EXISTS`)
        send(`* 0 RECENT`)
        send(`* ${f.unseen} UNSEEN`)
        send(`* OK [UIDVALIDITY 1001]`)
        send(`* FLAGS (\\Seen \\Flagged \\Draft \\Answered \\Deleted)`)
        send(`* OK [PERMANENTFLAGS (\\Seen \\Flagged \\Draft \\Answered \\Deleted)]`)
        send(`${cmd.tag} OK SELECT OK (READ-ONLY)`)
        break
      }
      case 'LIST': {
        const ref = dequote(cmd.parts[2] || '')
        const pat = dequote(cmd.parts[3] || '*')
        const list = Object.entries(FOLDERS).filter(
          ([p]) => patternMatch(p, pat)
        )
        for (const [p] of list) {
          const name = p.split('/').pop()
          send(`* LIST (\\HasNoChildren \\NoInferiors) "/" "${name}"`)
        }
        send(`${cmd.tag} OK LIST OK`)
        break
      }
      case 'STATUS': {
        const folder = FOLDERS[dequote(cmd.parts[2])]
        if (!folder) {
          send(`${cmd.tag} NO unknown mailbox`)
          break
        }
        send(
          `* STATUS ${dequote(cmd.parts[2])} (MESSAGES ${folder.exists} RECENT ${folder.recent} UNSEEN ${folder.unseen} UIDNEXT ${folder.exists + 1} UIDVALIDITY 1001)`
        )
        send(`${cmd.tag} OK STATUS OK`)
        break
      }
      case 'SEARCH': {
        const crit = cmd.parts.slice(3).join(' ').toUpperCase()
        let uids = currentFolder ? currentFolder.mails.map(m => m.uid) : []
        const m = /SUBJECT\s+"?([^"\s]+(?:\s[^"\s]+)*?)"?/i.exec(crit)
        if (m) {
          const q = m[1].toLowerCase()
          uids = uids.filter(u => {
            const mail = currentFolder.mails.find(x => x.uid === u)
            return mail.subject.toLowerCase().includes(q)
          })
        }
        send(`* SEARCH ${uids.join(' ')}`)
        send(`${cmd.tag} OK SEARCH OK`)
        break
      }
      case 'ID':
        send('* ID NIL')
        send(`${cmd.tag} OK ID completed`)
        break
      case 'ENABLE':
        send(`${cmd.tag} OK ENABLE completed`)
        break
      case 'NOOP':
        send(`${cmd.tag} OK NOOP OK`)
        break
      case 'TAGGED':
      case 'IDLE': {
        const idle = first === 'IDLE'
        if (idle) {
          setTimeout(() => {
            if (socket.destroyed) return
            send(`* RECENT 1`)
            send(`${cmd.tag} OK IDLE terminated`),
            setTimeout(() => {
              if (socket.destroyed) return
            }, 200)
          }, 3000)
        } else {
          send(`${cmd.tag} OK OK`)
        }
        break
      }
      case 'LOGOUT':
        send('* BYE dummy-IMAP logging out')
        send(`${cmd.tag} OK LOGOUT OK`)
        socket.end()
        break
      case 'STORE': {
        const [range, flag, ...rest] = cmd.parts.slice(2)
        const add = (rest[0] || '').toUpperCase() === 'FLAGS'
        const flags = flag
        if (!currentFolder) {
          send(`${cmd.tag} BAD not SELECTed`)
          break
        }
        for (const mail of currentFolder.mails) {
          if (add === true) {
            if (flags.includes('Seen')) mail.seen = true
            if (flags.includes('Flagged')) mail.flagged = true
          }
        }
        currentFolder.unseen = currentFolder.mails.filter(m => !m.seen).length
        send(`${cmd.tag} OK STORE OK`)
        break
      }
      case 'UID': {
        const sub = (cmd.parts[2] || '').toUpperCase()
        if (sub === 'FETCH' || sub === 'SEARCH' || sub === 'STORE') {
          cmd.parts = [
            cmd.parts[0],
            sub,
            ...cmd.parts.slice(3)
          ]
          cmd.byUid = true
          return handle(cmd)
        }
        send(`${cmd.tag} BAD UID ${sub} not supported`)
        break
      }
      case 'FETCH': {
        handleFetch(cmd)
        break
      }
      case 'OK':
        break
      case 'BYE':
        socket.end()
        break
      default:
        send(`${cmd.tag} BAD unknown command ${first}`)
    }
  }

  function handleFetch (cmd) {
    if (!currentFolder) {
      send(`${cmd.tag} BAD not SELECTed`)
      return
    }
    const range = cmd.parts[2] || '*'
    const attrsStr = cmd.parts.slice(3).join(' ').toUpperCase()
    const attrs = new Set(attrsStr.replace(/[()]/g, '').split(/\s+/).filter(Boolean))
    if (cmd.byUid) attrs.add('UID')
    const rangeUids = parseRange(range, currentFolder, !!cmd.byUid)
    for (const mail of currentFolder.mails) {
      if (!rangeUids.includes(mail.uid)) continue
      const id = currentFolder.mails.indexOf(mail) + 1
      const seg = [`* ${id} FETCH (`]
      if (attrs.has('UID')) seg.push(`UID ${mail.uid}`)
      if (attrs.has('FLAGS'))
        seg.push(
          'FLAGS (' +
          (mail.seen ? '\\Seen ' : '') +
          (mail.flagged ? '\\Flagged ' : '') +
          ')'.trimEnd()
        )
      if (attrs.has('INTERNALDATE') || attrs.has('UID') && !attrs.has('INTERNALDATE')) {
        seg.push(`INTERNALDATE "${internalDate(mail.date)}"`)
      }
      if (attrs.has('ENVELOPE')) {
        seg.push(`ENVELOPE (${q(mail.date)} ${q(mail.subject)} ${addrList([mail.from])} NIL ${addrList([mail.from])} ${addrList(mail.to)} ${addrList(mail.cc || [])} NIL ${q(mail.inReplyTo)} ${q(mail.messageId)})`)
      }
      if (attrs.has('BODYSTRUCTURE')) {
        seg.push(bodyStructure(mail))
      } else if (attrs.has('RFC822.SIZE')) {
        seg.push(`RFC822.SIZE ${mail.source.length}`)
      }
      if (
        attrs.has('RFC822') ||
        attrs.has('BODY') ||
        attrs.has('BODY[.HEADER]') ||
        attrs.has('BODY.PEEK[HEADER]') ||
        attrs.has('BODY[1.HEADER]') ||
        attrs.has('BODY.PEEK[1.HEADER]') ||
        attrs.has('BODY.PEEK[header]') ||
        attrs.has('BODY.PEEK[]') ||
        attrs.has('BODY[]')
      ) {
        seg.push(`BODY[${hdrOnly(attrs)}] {${mail.source.length}}\r\n${mail.source}`)
      }
      seg.push(')')
      sendRaw(seg.join(' '))
      socket.write(toBuf('\r\n'))
    }
    send(`${cmd.tag} OK FETCH OK`)
  }
  function hdrOnly (attrs) {
    if (attrs.has('BODY.PEEK[HEADER]')) return ''
    if (attrs.has('BODY[.HEADER]')) return ''
    return ''
  }
  function addrList (list) {
    if (!list || !list.length) return 'NIL'
    const parts = list
      .map(a => `(${q(a.name || '')} NIL ${q(a.address.split('@')[0] || '')} ${q(a.address.split('@')[1] || '')})`)
      .join(' ')
    return `(${parts})`
  }
  function bodyStructure (mail) {
    const isMultipart = !!(mail.html && mail.text) || (mail.attachments || []).some(a => a.filename)
    if (isMultipart) {
      const parts = []
      if (mail.text) {
        parts.push(
          `("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "7BIT" ${mail.text.length} ${Math.ceil(mail.text.length / 80)})`
        )
      }
      if (mail.html) {
        parts.push(
          `("TEXT" "HTML" ("CHARSET" "utf-8") NIL NIL "7BIT" ${mail.html.length} ${Math.ceil(mail.html.length / 80)})`
        )
      }
      for (const att of mail.attachments || []) {
        if (att.filename) {
          const [type, subtype, ...rest] = String(att.contentType || 'application/octet-stream').split(/[\s/;/]+/)
          parts.push(
            `(${type || 'APPLICATION'} ${subtype || 'OCTETSTREAM'} ("FILENAME" "${esc(att.filename)}" "CHARSET" "utf-8") NIL "BASE64" ${(att.body || '').length})`
          )
        }
      }
      return `BODYSTRUCTURE (${parts.join(' ')} "ALTERNATIVE" ("BOUNDARY" "leoposta-${mail.uid}"))`
    }
    const ctype = mail.html ? 'text/html' : 'text/plain'
    return `BODYSTRUCTURE ("TEXT" ${ctype.toUpperCase().split('/')[1]} ("CHARSET" "utf-8") NIL NIL "7BIT" ${(mail.text || mail.html || '').length} ${Math.ceil((mail.text || mail.html || '').length / 80)})`
  }
  function parseRange (range, folder, byUid = false) {
    const mails = folder.mails
    const keys = byUid ? mails.map(m => m.uid) : mails.map((_, i) => i + 1)
    const max = keys.length ? Math.max(...keys) : 0
    const num = (t) => (t === '*' ? max : Number(t))
    const picked = new Set()
    for (const part of String(range || '*').split(',')) {
      const [a, b = a] = part.split(':')
      const lo = Math.min(num(a), num(b))
      const hi = Math.max(num(a), num(b))
      if (Number.isNaN(lo) || Number.isNaN(hi)) continue
      keys.forEach((k, i) => { if (k >= lo && k <= hi) picked.add(mails[i].uid) })
    }
    return mails.map(m => m.uid).filter(u => picked.has(u))
  }

  function pump () {
    for (;;) {
      let cmd
      try {
        cmd = parseCommand(buf, null)
      } catch (e) {
        log(tag, 'ERROR', 'parse failed: ' + e.message)
        cmd = null
      }
      if (!cmd) {
        if (buf.length > 1024 * 1024) {
          log(tag, 'ERROR', 'oversized buffer; closing')
          socket.destroy()
        }
        return
      }
      buf = cmd.newBuf
      try {
        handle(cmd)
      } catch (e) {
        log(tag, 'ERROR', 'handle failed: ' + (e && e.stack))
        try { socket.end() } catch {}
        return
      }
    }
  }

  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk])
    pump()
  })
  socket.on('error', (e) => log(tag, 'ERROR', 'socket error: ' + e.message))
  socket.on('close', () => log(tag, 'INFO', 'client disconnected'))
}

function patternMatch (p, pat) {
  if (pat === '*' || pat === '/') return true
  if (pat.endsWith('*')) return p.startsWith(pat.slice(0, -1).toLowerCase())
  return p.localeCompare(pat) === 0
}
function dequote (s) {
  if (s == null) return ''
  s = String(s).trim()
  if (s.startsWith('"') && s.endsWith('"')) return s.slice(1, -1)
  if (s === 'NIL') return ''
  return s
}

if (require.main === module) {
  startServer()
}
module.exports = { startServer }
