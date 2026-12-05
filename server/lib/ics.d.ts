export interface ExpandedOccurrence { start: string, end: string, recurring: boolean }
export function expandForRange(ics: string, startMs?: number, endMs?: number): ExpandedOccurrence[]
