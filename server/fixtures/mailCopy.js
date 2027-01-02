const day = 86_400_000

function since(today, months) {
  const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - months + 1, 0, 12))
  end.setUTCDate(Math.min(end.getUTCDate(), today.getUTCDate()))
  return end
}

function deliveryDate(anchor, sample, today) {
  for (const months of [0, 3, 12]) {
    const base = since(anchor, months)
    for (const days of [0, 1]) {
      const expected = new Date(base.getTime() - days * day)
      if (sample.internal === expected.toISOString().slice(0, 10)) {
        return new Date(since(today, months).getTime() - days * day)
      }
    }
  }
  throw Error('Missing relative date for a shared mail example')
}

export function copyMail(examples, today) {
  const anchor = new Date(examples.asOf)
  const samples = examples.samples.map(sample => ({
    ...sample, date: deliveryDate(anchor, sample, today)
  }))
  const totals = Object.fromEntries([-1, 0, 1].map(offset => {
    const start = new Date(today.getTime() + offset * day)
    const counts = examples.windows.map(({ months, archive }) => {
      const first = months ? since(start, months) : null
      return samples.filter(row => (archive || row.folder === 'INBOX') && (!first || row.date >= first)).length
    })
    return [start.toISOString().slice(0, 10), counts]
  }))
  return { samples, totals }
}

export function copyStartDelay(now, duration) {
  const remaining = day - now.getTime() % day
  return remaining <= duration ? remaining : 0
}
