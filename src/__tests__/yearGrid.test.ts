import { describe, it, expect } from 'vitest'
import { yearGrid } from '../lib/calendarView'

describe('yearGrid', () => {
  it('has 31 rows of 12 months; days a month does not have are empty', () => {
    const g = yearGrid(2026)
    expect(g).toHaveLength(31)
    expect(g.every((row) => row.length === 12)).toBe(true)
    expect(g[0][0]).toMatchObject({ dateStr: '2026-01-01', weekday: 4 })
    expect(g[30][11]).toMatchObject({ dateStr: '2026-12-31' })
    expect(g[28][1]).toBeNull()
    expect(g[29][1]).toBeNull()
    expect(g[30][3]).toBeNull()
  })
  it('knows leap years and weekdays (0 = Sunday)', () => {
    expect(yearGrid(2028)[28][1]).toMatchObject({ dateStr: '2028-02-29' })
    expect(yearGrid(2027)[28][1]).toBeNull()
    expect(yearGrid(2026)[0].map((c) => c && c.weekday)).toEqual([4, 0, 0, 3, 5, 1, 3, 6, 2, 4, 0, 2])
  })
})
