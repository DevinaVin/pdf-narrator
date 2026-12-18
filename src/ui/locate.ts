import { wordAt, type DocText, type Position, type RawPage } from '../text'

/** Finds the word for a click on a page: the one under the pointer, else the nearest one on the same line. */
export function wordFromPoint(doc: DocText, page: RawPage, spans: HTMLElement[], scale: number, x: number, y: number): Position | null {
  const target = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-item]')
  let item = target && spans[Number(target.dataset.item)] === target ? Number(target.dataset.item) : -1
  if (item < 0 || !page.items[item].str.trim()) item = nearestItem(page, spans, scale, x, y)
  if (item < 0) return null
  return wordAt(doc, { page: page.index, item, offset: offsetIn(spans[item], x, y) })
}

/**
 * Nearest by line first, then along the line, so a click past the end of a short line stays on that
 * line. Headers take part too: a click beside a skipped header belongs to it, and so does nothing.
 */
function nearestItem(page: RawPage, spans: HTMLElement[], scale: number, x: number, y: number): number {
  let best = -1
  let bestDown = Infinity
  let bestAcross = Infinity
  page.items.forEach((raw, i) => {
    if (!raw.str.trim() || !spans[i]?.isConnected) return
    const r = spans[i].getBoundingClientRect()
    const height = raw.h * scale || r.height
    const across = Math.max(r.left - x, x - r.right, 0)
    // Half of the usual space between lines belongs to each line.
    const down = Math.max(Math.max(r.top - y, y - r.bottom, 0) - height * 0.35, 0)
    if (down > height || across > Math.max(height * 10, page.width! * scale * 0.15)) return
    if (down < bestDown || (down === bestDown && across < bestAcross)) {
      best = i
      bestDown = down
      bestAcross = across
    }
  })
  return best
}

/** Character offset in a span's text at the point, or at the place in the span closest to it. */
function offsetIn(span: HTMLElement, x: number, y: number): number {
  const r = span.getBoundingClientRect()
  const inside = (v: number, from: number, to: number) => Math.max(from + Math.min(1, (to - from) / 2), Math.min(v, to - Math.min(1, (to - from) / 2)))
  const cx = inside(x, r.left, r.right)
  const cy = inside(y, r.top, r.bottom)
  const caret = caretFromPoint(cx, cy)
  if (caret && caret.node.parentNode === span) return caret.offset
  // Something covers the span there, such as an overlapping line: estimate from the distance along it.
  return Math.round((span.textContent!.length * (cx - r.left)) / (r.width || 1))
}

function caretFromPoint(x: number, y: number): { node: Node; offset: number } | null {
  if (document.caretPositionFromPoint) {
    const p = document.caretPositionFromPoint(x, y)
    return p && { node: p.offsetNode, offset: p.offset }
  }
  const r = document.caretRangeFromPoint?.(x, y)
  return r ? { node: r.startContainer, offset: r.startOffset } : null
}
