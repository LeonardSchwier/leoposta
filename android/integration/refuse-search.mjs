export function relaySearch(client, local, term = '') {
  let inbox = false
  let pending = ''
  client.on('data', chunk => {
    pending += chunk.toString('latin1')
    if (pending.length > 65536) return client.destroy()
    for (let end; (end = pending.indexOf('\r\n')) >= 0;) {
      const line = pending.slice(0, end)
      pending = pending.slice(end + 2)
      if (/^\w+ (?:EXAMINE|SELECT) /i.test(line)) inbox = /^\w+ EXAMINE "?INBOX"?$/i.test(line)
      const search = /^(\w+) (?:UID )?SEARCH /i.exec(line)
      if (inbox && search && line.includes(term)) client.write(search[1] + ' NO Search unavailable in this folder\r\n')
      else local.write(line + '\r\n', 'latin1')
    }
  })
}
