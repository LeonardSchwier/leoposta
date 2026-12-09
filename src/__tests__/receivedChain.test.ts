import { linearTime } from './linearTime'
import { describe, it, expect } from 'vitest'
import { receivedChain } from '../lib/receivedChain'

const HEADERS = [
  'Received: from relay.example.test (relay.example.test [192.0.2.7])',
  '\tby mx.example.test with ESMTPS id 4abc; Tue, 08 Dec 2026 10:00:01 +0000',
  'Received: from unknown (HELO spammer.invalid) (198.51.100.9)',
  '\tby relay.example.test; Tue, 08 Dec 2026 09:59:58 +0000',
  'From: Win <prize@spammer.invalid>',
  'X-Received: by 2002:a05::1 with SMTP id x; Tue, 08 Dec 2026 10:00:02 +0000',
  'Subject: hi',
  '',
].join('\r\n')

describe('receivedChain: the way a mail took, first hop first', () => {
  it('reads every Received header, unfolded, oldest first, with sender host, address, receiver and time', () => {
    expect(receivedChain(HEADERS)).toEqual([
      { from: 'unknown (HELO spammer.invalid)', ip: '198.51.100.9', by: 'relay.example.test', date: 'Tue, 08 Dec 2026 09:59:58 +0000' },
      { from: 'relay.example.test', ip: '192.0.2.7', by: 'mx.example.test', date: 'Tue, 08 Dec 2026 10:00:01 +0000' },
    ])
  })

  it('ignores X-Received and other headers; no Received gives an empty chain', () => {
    expect(receivedChain('Subject: x\r\nX-Received: by a; Tue, 08 Dec 2026 10:00:02 +0000\r\n\r\n')).toEqual([])
  })

  it('keeps hops it cannot fully read, with what it could read', () => {
    expect(receivedChain('Received: by local.example.test (Postfix, from userid 0)\r\n\r\n'))
      .toEqual([{ from: '', ip: '', by: 'local.example.test', date: '' }])
    expect(receivedChain('Received: from a.example.test ([IPv6:2001:db8::1])\r\n by b.example.test; Mon, 7 Dec 2026 08:00:00 +0100\r\n'))
      .toEqual([{ from: 'a.example.test', ip: '2001:db8::1', by: 'b.example.test', date: 'Mon, 7 Dec 2026 08:00:00 +0100' }])
  })

  it('stays linear on hostile input', () => {
    const parens = linearTime((n) => { const s = 'Received: from ' + '('.repeat(n) + '\r\n'; return () => receivedChain(s) })
    expect(parens.ok, parens.detail).toBe(true)
    const bys = linearTime((n) => { const s = 'Received:' + ' by'.repeat(n / 2) + '\r\n'; return () => receivedChain(s) })
    expect(bys.ok, bys.detail).toBe(true)
  })
})
