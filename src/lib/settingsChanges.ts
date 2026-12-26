import { describeRule, type Rule } from './rules'

export interface Change { name: string, label: string, from: string, to: string, warning: string }

const LABELS: Record<string, string> = {
  undoSendSeconds: 'Undo send, seconds', trackingProtection: 'Tracking protection', linkProtection: 'Ask before opening links',
  authWarnings: 'Sender check warnings', safeView: 'Simplified view', downloadAsk: 'Ask where to save attachments',
  dateLocale: 'Date format', spellcheck: 'Spell check', spellLang: 'Spelling language', grammarCheck: 'Grammar check', keyLookup: 'Online key search',
  grammarPort: 'Grammar server port', refreshInterval: 'Inbox auto-refresh',
}
const PROTECTIONS = new Set(['trackingProtection', 'linkProtection', 'authWarnings', 'safeView', 'downloadAsk'])

const show = (v: unknown) => (v === true ? 'on' : v === false ? 'off' : String(v))

function warningFor(name: string, value: unknown): string {
  if (PROTECTIONS.has(name) && value === false) return 'Switches off a protection'
  if (name === 'keyLookup' && value === true) return 'Addresses you search keys for are sent to their mail domain and keys.openpgp.org'
  if (name === 'grammarCheck' && value === true) return 'Text you write is sent to the grammar server on this computer'
  return ''
}

export function preferenceChanges(current: object, incoming: Record<string, unknown>): Change[] {
  const now = current as Record<string, unknown>
  return Object.entries(incoming)
    .filter(([name, value]) => name in now && now[name] !== value)
    .map(([name, value]) => ({ name, label: LABELS[name] ?? name, from: show(now[name]), to: show(value), warning: warningFor(name, value) }))
}

function isRule(r: unknown): r is Rule {
  const rule = r as Partial<Rule> | null
  return !!rule && Array.isArray(rule.conditions) && rule.conditions.every((c) => !!c) && typeof rule.action === 'object' && !!rule.action
}

export function ruleLines(rules: unknown[]): { text: string, warning: boolean }[] {
  return rules.map((r) => (isRule(r)
    ? { text: `${describeRule(r)}${r.enabled ? '' : ' (switched off)'}`, warning: r.enabled && r.action.type === 'move' }
    : { text: 'A rule that cannot be read', warning: false }))
}
