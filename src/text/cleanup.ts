import type { Line, LinePart, RawPage } from './types'

const BAND = 0.08
/** A gap wider than this fraction of the text height, with no space character, separates two words. */
const WORD_GAP = 0.15
/** Items may overlap this much (kerning) and still be one word; further left is a new word. */
const WORD_OVERLAP = 0.5
const LINE_SHIFT = 0.5
/** An item drawn again within this fraction of the height on both axes is fake bold. */
const REPEAT_OFFSET = 0.2
/** ...and under this fraction of the item's width, so narrow repeated letters ("ll") are real text. */
const REPEAT_WIDTH = 0.5

interface Scratch { page: number; parts: LinePart[]; x: number; y: number; h: number; heights: Map<number, number> }

/** Text of a line as words would read it: joined parts glue together, others get a space; repeats are skipped. */
export function lineText(parts: LinePart[]): string {
  let out = ''
  for (const p of parts) if (!p.repeat) out += (p.joinsPrev ? '' : ' ') + p.text
  return out.replace(/\s+/g, ' ').trim()
}

/** The text height most of the line's characters have, so superscripts and drop caps do not count. */
function dominantHeight(l: Scratch): number {
  let best = l.h
  let weight = -1
  for (const [h, n] of l.heights) if (n > weight) [best, weight] = [h, n]
  return best
}

function splitLines(page: RawPage): Scratch[] {
  const lines: Scratch[] = []
  let cur: Scratch | null = null
  let last: Scratch | null = null // line of the previous item, even when it ended
  let prevRight = 0
  let prevText = ''
  page.items.forEach((it, item) => {
    if (it.str === '') {
      if (it.hasEOL) cur = null
      return
    }
    const before = item > 0 ? page.items[item - 1] : null
    if (
      last && before && before.str === it.str &&
      Math.abs(before.x - it.x) < Math.min(REPEAT_OFFSET * it.h, REPEAT_WIDTH * it.w) &&
      Math.abs(before.y - it.y) < REPEAT_OFFSET * it.h
    ) {
      last.parts.push({ item, start: 0, end: it.str.length, text: it.str, joinsPrev: false, repeat: true })
      if (it.hasEOL) cur = null
      return
    }
    if (cur && Math.abs(it.y - cur.y) > LINE_SHIFT * Math.max(it.h, cur.h)) cur = null
    let joinsPrev = false
    if (cur) {
      const gap = it.x - prevRight
      const h = Math.max(it.h, cur.h)
      joinsPrev = !/\s$/.test(prevText) && !/^\s/.test(it.str) && gap <= WORD_GAP * h && gap >= -WORD_OVERLAP * h
      cur.h = Math.max(cur.h, it.h)
    } else {
      cur = { page: page.index, parts: [], x: it.x, y: it.y, h: it.h, heights: new Map() }
      lines.push(cur)
    }
    cur.heights.set(it.h, (cur.heights.get(it.h) ?? 0) + it.str.trim().length)
    cur.parts.push({ item, start: 0, end: it.str.length, text: it.str, joinsPrev })
    last = cur
    prevRight = it.x + it.w
    prevText = it.str
    if (it.hasEOL) cur = null
  })
  return lines.filter((l) => lineText(l.parts) !== '')
}

const key = (text: string) => text.replace(/\d/g, '#').replace(/\s+/g, ' ')

/** How many pages to each side may have the same running title. Books change it with each chapter and section. */
const NEIGHBOURS = 4
const ALIKE = 0.6

const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}]/gu, '')

/** Share of letter pairs that two texts have in common, from 0 to 1. Recognition gets single letters wrong. */
function alike(a: string, b: string): number {
  const pairs = (s: string) => Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2))
  const [of, rest] = [pairs(a), pairs(b)]
  const total = of.length + rest.length
  const common = of.filter((p) => {
    const at = rest.indexOf(p)
    if (at >= 0) rest.splice(at, 1)
    return at >= 0
  }).length
  return total ? (2 * common) / total : 0
}

/**
 * Page numbers and running titles of scanned pages. Their margins vary too much for a fixed band, so
 * this looks at the first and the last row of each page: a lone number, or much the same as on pages nearby.
 */
function scannedEdges(pages: RawPage[], perPage: Scratch[][]): Scratch[] {
  const rows = pages.map((page, i) => {
    const lines = page.scanned ? perPage[i] : []
    if (lines.length < 2) return []
    const ys = lines.map((l) => l.y)
    return [Math.max(...ys), Math.min(...ys)].map((y) => {
      const row = lines.filter((l) => Math.abs(l.y - y) <= LINE_SHIFT * l.h)
      return { row, text: row.map((l) => lineText(l.parts)).join(' ') }
    })
  })
  return rows.flatMap((edges, i) => edges.flatMap(({ row, text }, edge) => {
    const bare = text.replace(/[^\p{L}\p{N}]/gu, '')
    if (/^(\d{1,4}|[ivxl]{1,7})$/i.test(bare)) return row
    const mine = letters(text)
    if (mine.length < 4) return []
    let same = 0
    for (let j = Math.max(0, i - NEIGHBOURS); j <= Math.min(rows.length - 1, i + NEIGHBOURS); j++) {
      const other = j === i ? undefined : rows[j][edge]
      if (other && alike(mine, letters(other.text)) >= ALIKE) same++
    }
    return same >= 2 ? row : []
  }))
}

export function cleanupPages(pages: RawPage[], opts: { skipHeaders: boolean }): { lines: Line[]; skippedLines: number } {
  const perPage = pages.map(splitLines)
  const skip = new Set<Scratch>()

  if (opts.skipHeaders) {
    const inBand = (page: RawPage, l: Scratch) => {
      const rel = l.y - (page.bottom ?? 0)
      return rel > page.height * (1 - BAND) || rel < page.height * BAND
    }
    const pagesWithKey = new Map<string, number>()
    const candidates: [Scratch, string][] = []
    pages.forEach((page, i) => {
      const seen = new Set<string>()
      for (const l of perPage[i]) {
        if (!inBand(page, l)) continue
        const k = key(lineText(l.parts))
        candidates.push([l, k])
        if (!seen.has(k)) {
          seen.add(k)
          pagesWithKey.set(k, (pagesWithKey.get(k) ?? 0) + 1)
        }
      }
    })
    for (const l of scannedEdges(pages, perPage)) skip.add(l)
    for (const [l, k] of candidates) {
      const n = pagesWithKey.get(k)!
      if (/^#+$/.test(k) || (n >= 3 && n >= pages.length / 2)) skip.add(l)
    }
  }

  const lines: Line[] = []
  let prev: Scratch | null = null
  for (const scratch of perPage.flat()) {
    if (skip.has(scratch)) continue
    const h = dominantHeight(scratch)
    if (prev) {
      const last = lines[lines.length - 1]
      if (prev.page === scratch.page) {
        if (scratch.y - prev.y > LINE_SHIFT * Math.max(prev.h, scratch.h)) last.jumpAfter = true
        else {
          const smaller = Math.min(...[last.h, h].filter((x) => x > 0), 1e9)
          last.gapAfter = Math.abs(prev.y - scratch.y) / (smaller === 1e9 ? 1 : smaller)
        }
      }
    }
    lines.push({ page: scratch.page, parts: scratch.parts, x: scratch.x, h, gapAfter: 0, jumpAfter: false })
    prev = scratch
  }
  return { lines, skippedLines: skip.size }
}
