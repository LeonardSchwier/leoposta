import { describe, it, expect } from 'vitest'
import { ruleProblem, type Rule } from '../lib/rules'

const rule = (patch: Partial<Rule>): Rule => ({ enabled: true, conditions: [{ field: 'from', operator: 'contains', value: 'erika' }], action: { type: 'flag' }, ...patch })

describe('ruleProblem', () => {
  it('a rule that would match every message is refused with a reason', () => {
    expect(ruleProblem(rule({ conditions: [] }), 0)).toBe('Rule 1: add a condition')
    expect(ruleProblem(rule({ conditions: [{ field: 'from', operator: 'contains', value: '  ' }] }), 1)).toBe('Rule 2: enter a value for every condition')
  })
  it('a disabled rule may be kept unfinished; a complete one is fine', () => {
    expect(ruleProblem(rule({ enabled: false, conditions: [] }), 0)).toBeNull()
    expect(ruleProblem(rule({}), 0)).toBeNull()
  })
})
