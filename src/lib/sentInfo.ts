export interface SentInfo {
  rejected?: string[]
  queued?: boolean
  undo?: { id: string, seconds: number, subject: string, account?: string }
}
