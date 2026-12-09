export interface SentInfo {
  rejected?: string[]
  undo?: { id: string, seconds: number, subject: string }
}
