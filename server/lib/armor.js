export const PRIVATE_KEY_BLOCK = 'PRIVATE KEY BLOCK'

export function armorLine(edge, label) {
  return `-----${edge} PGP ${label}-----`
}
