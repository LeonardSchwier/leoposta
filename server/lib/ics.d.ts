export interface ExpandedOccurrence { start: string, end: string, recurring: boolean, summary: string, allDay: boolean, recurrenceId?: string }
export function expandForRange(ics: string, startMs?: number, endMs?: number, limit?: { max: number, until: number } | null): ExpandedOccurrence[]
