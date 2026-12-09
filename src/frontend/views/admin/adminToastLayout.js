import { ADMIN_TOAST_VISIBLE_COUNT } from './adminToastQueue.js'

// One bottom edge for both states: collapsed cards peek above the front card;
// expanded cards travel to the total heights and gaps of the cards ahead.
const GAP = 8
const PEEK = 9
const SCALE_STEP = 0.04
const INITIAL_HEIGHT = 66

export function getAdminToastLayout(toasts, heights, expanded) {
  const sorted = [...toasts].reverse()
  const frontHeight = heights.get(sorted[0]?.id) || INITIAL_HEIGHT
  let expandedExtent = 0
  let collapsedExtent = 0
  const cards = sorted.map((toast, depth) => {
    const measured = heights.get(toast.id)
    const hidden = !expanded && depth >= ADMIN_TOAST_VISIBLE_COUNT
    const offset = expanded ? expandedExtent : PEEK * Math.min(ADMIN_TOAST_VISIBLE_COUNT - 1, depth)
    const scale = expanded ? 1 : 1 - SCALE_STEP * Math.min(ADMIN_TOAST_VISIBLE_COUNT - 1, depth)
    const height = expanded || depth === 0 ? measured : frontHeight
    if (!hidden) {
      collapsedExtent = Math.max(collapsedExtent, Math.ceil(frontHeight * scale + offset))
    }
    expandedExtent += (measured || INITIAL_HEIGHT) + GAP
    return { toast, depth, offset, scale, height, hidden }
  })
  return { cards, extent: expanded ? Math.max(0, expandedExtent - GAP) : collapsedExtent }
}
