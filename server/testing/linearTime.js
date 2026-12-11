function best(fn, runs) {
  let min = Infinity
  for (let i = 0; i < runs; i++) {
    const t = process.cpuUsage()
    fn()
    const used = process.cpuUsage(t)
    min = Math.min(min, (used.user + used.system) / 1000)
    if (min > 250) break
  }
  return min
}

export function linearTime(build, { n = 10_000, factor = 4, floorMs = 50, maxRatio = 8, runs = 3 } = {}) {
  const small = best(build(n), runs)
  const big = best(build(n * factor), runs)
  const ratio = big / Math.max(small, 0.5)
  return { ok: big < floorMs || ratio < maxRatio, small, big, ratio }
}

export function describeTiming({ small, big, ratio }) {
  return `${small.toFixed(1)} ms at n, ${big.toFixed(1)} ms at 4n (x${ratio.toFixed(1)}; linear is about x4, quadratic x16)`
}
