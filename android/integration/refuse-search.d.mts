import type { Socket } from 'node:net'

export function relaySearch(client: Socket, local: Socket, term?: string): void
