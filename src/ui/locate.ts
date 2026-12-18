import { wordAt, type DocText, type Position, type RawPage } from '../text'

/** Finds the word for a click on a page: the one under the pointer, else the nearest one on the same line. */
export function wordFromPoint(doc: DocText, page: RawPage, spans: HTMLElement[], scale: number, x: number, y: number): Position | null {
  const target = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-item]')
  let item = target && spans[Number(target.dataset.item)] === target ? Number(target.dataset.item) : -1
  if (item < 0 || !page.items[item].str.trim()) item = nearestItem(page, spans, scale, x, y)
  if (item < 0) return null
  return wordAt(doc, { page: page.index, item, offset: offsetIn(spans[item], x, y) })
}

/** Neighbouring items on one line of one column. */
interface Run { left: number; right: number; top: number; bottom: number; height: number; items: { item: number; left: number; right: number }[] }

/** Distance between two intervals, 0 when they overlap. */
const gap = (a: number, b: number, c: number, d: number) => Math.max(c - b, a - d, 0)

/**
 * First settles on a column by plain distance, then on a line in it by height, so that a click past the
 * end of a short line stays on that line and a click between lines stays in its column. Headers take
 * part too: a click beside a skipped header belongs to it, and so does nothing.
 */
function nearestItem(page: RawPage, spans: HTMLElement[], scale: number, x: number, y: number): number {
  const reachable = runsOf(page, spans, scale).flatMap((run) => {
    const across = gap(run.left, run.right, x, x)
    // About half of the usual space between lines belongs to each line.
    const down = Math.max(gap(run.top, run.bottom, y, y) - run.height * 0.35, 0)
    const tooFar = down > run.height || across > Math.max(run.height * 10, page.width! * scale * 0.15)
    return tooFar ? [] : [{ run, across, down }]
  })
  if (!reachable.length) return -1
  const { run: near } = reachable.reduce((a, b) => (Math.hypot(b.across, b.down) < Math.hypot(a.across, a.down) ? b : a))
  const { run } = reachable
    .filter((r) => gap(near.left, near.right, r.run.left, r.run.right) === 0)
    .reduce((a, b) => (b.down < a.down || (b.down === a.down && b.across < a.across) ? b : a))
  return run.items.reduce((a, b) => (gap(b.left, b.right, x, x) < gap(a.left, a.right, x, x) ? b : a)).item
}

function runsOf(page: RawPage, spans: HTMLElement[], scale: number): Run[] {
  const runs: Run[] = []
  page.items.forEach((raw, item) => {
    if (!raw.str.trim() || !spans[item]?.isConnected) return
    const { left, right, top, bottom } = spans[item].getBoundingClientRect()
    const height = raw.h * scale || bottom - top
    const last = runs[runs.length - 1]
    const level = last && Math.min(bottom, last.bottom) - Math.max(top, last.top) > Math.min(bottom - top, last.bottom - last.top) / 2
    if (level && gap(last.left, last.right, left, right) < height * 1.2) {
      last.left = Math.min(last.left, left)
      last.right = Math.max(last.right, right)
      last.top = Math.min(last.top, top)
      last.bottom = Math.max(last.bottom, bottom)
      last.height = Math.max(last.height, height)
      last.items.push({ item, left, right })
    } else {
      runs.push({ left, right, top, bottom, height, items: [{ item, left, right }] })
    }
  })
  return runs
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
