export function messageRange(exists, limitN, offsetN = 0) {
  const end = exists - offsetN
  if (end <= 0) return { empty: true, start: 1, end: 0 }
  const start = Math.max(1, end - limitN + 1)
  return { empty: false, start, end }
}
