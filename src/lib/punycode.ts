const BASE = 36, TMIN = 1, TMAX = 26, SKEW = 38, DAMP = 700, INITIAL_BIAS = 72, INITIAL_N = 128

function adapt(delta: number, points: number, first: boolean): number {
  let d = first ? Math.floor(delta / DAMP) : delta >> 1
  d += Math.floor(d / points)
  let k = 0
  while (d > ((BASE - TMIN) * TMAX) >> 1) {
    d = Math.floor(d / (BASE - TMIN))
    k += BASE
  }
  return k + Math.floor(((BASE - TMIN + 1) * d) / (d + SKEW))
}

function digit(c: number): number {
  if (c >= 48 && c <= 57) return c - 22
  if (c >= 65 && c <= 90) return c - 65
  if (c >= 97 && c <= 122) return c - 97
  return BASE
}

function decodeLabel(input: string): string | null {
  const out: number[] = []
  const last = input.lastIndexOf('-')
  for (let j = 0; j < Math.max(last, 0); j++) {
    if (input.charCodeAt(j) >= 128) return null
    out.push(input.charCodeAt(j))
  }
  let n = INITIAL_N, bias = INITIAL_BIAS, i = 0
  for (let pos = last > 0 ? last + 1 : 0; pos < input.length;) {
    const oldi = i
    for (let w = 1, k = BASE; ; k += BASE) {
      if (pos >= input.length) return null
      const d = digit(input.charCodeAt(pos++))
      if (d >= BASE) return null
      i += d * w
      const t = k <= bias ? TMIN : k >= bias + TMAX ? TMAX : k - bias
      if (d < t) break
      w *= BASE - t
      if (w > 0x7fffffff) return null
    }
    bias = adapt(i - oldi, out.length + 1, oldi === 0)
    n += Math.floor(i / (out.length + 1))
    i %= out.length + 1
    if (n > 0x10ffff) return null
    out.splice(i++, 0, n)
  }
  return String.fromCodePoint(...out)
}

export function hostToUnicode(host: string): string {
  return host.split('.').map((label) => {
    if (!/^xn--/i.test(label)) return label
    return decodeLabel(label.slice(4).toLowerCase()) ?? label
  }).join('.')
}
