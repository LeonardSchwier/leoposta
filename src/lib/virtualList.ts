export const DEFAULT_ITEM_HEIGHT = 64
export const OVERSCAN = 5

export interface VirtualRangeInput {
  totalItems: number
  viewportHeight: number
  scrollTop: number
  itemHeight?: number
  overscan?: number
}

export interface VirtualRange {
  startIndex: number
  endIndex: number
  paddingTop: number
  paddingBottom: number
}

export function computeVirtualRange(input: VirtualRangeInput): VirtualRange {
  const { totalItems, viewportHeight, scrollTop } = input
  const H = input.itemHeight && input.itemHeight > 0 ? input.itemHeight : DEFAULT_ITEM_HEIGHT
  const O = input.overscan ?? OVERSCAN
  if (totalItems <= 0 || viewportHeight <= 0) {
    return { startIndex: 0, endIndex: 0, paddingTop: 0, paddingBottom: 0 }
  }
  const maxScrollTop = Math.max(0, totalItems * H - viewportHeight)
  const top = Number.isFinite(scrollTop) ? Math.min(Math.max(0, scrollTop), maxScrollTop) : 0
  const firstVisible = Math.floor(top / H)
  const visibleCount = Math.ceil(viewportHeight / H)
  const startIndex = Math.max(0, firstVisible - O)
  const endIndex = Math.min(totalItems, firstVisible + visibleCount + O)
  return {
    startIndex,
    endIndex,
    paddingTop: startIndex * H,
    paddingBottom: Math.max(0, (totalItems - endIndex) * H),
  }
}

export function scrollToReveal(input: { index: number, itemHeight: number, viewportHeight: number, scrollTop: number, totalItems: number }): number | null {
  const { index, itemHeight, viewportHeight, scrollTop, totalItems } = input
  if (!(viewportHeight > 0) || !(itemHeight > 0) || index < 0 || index >= totalItems) return null
  const top = index * itemHeight
  const bottom = top + itemHeight
  if (top < scrollTop) return top
  if (bottom > scrollTop + viewportHeight) return bottom - viewportHeight
  return null
}
