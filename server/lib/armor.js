export const PRIVATE_KEY_BLOCK = 'PRIVATE KEY BLOCK'

export function armorLine(edge, label) {
  return `-----${edge} PGP ${label}-----`
}

export function armoredBlock(text, label, endLabel = label, from = 0) {
  const begin = armorLine('BEGIN', label)
  const start = text.indexOf(begin, from)
  if (start < 0) return null
  const last = armorLine('END', endLabel)
  const stop = text.indexOf(last, start + begin.length)
  if (stop < 0) return null
  const end = stop + last.length
  return { block: text.slice(start, end), start, end }
}

export function armoredBlocks(text, label) {
  const blocks = []
  for (let found = armoredBlock(text, label); found; found = armoredBlock(text, label, label, found.end)) blocks.push(found.block)
  return blocks
}
