import type { Line, LinePart, RawPage } from './types'

const BAND = 0.08
/** A gap wider than this fraction of the text height, with no space character, separates two words. */
const WORD_GAP = 0.15
const LINE_SHIFT = 0.5

interface Scratch { page: number; parts: LinePart[]; x: number; y: number; h: number }

/** Text of a line as words would read it: joined parts glue together, others get a space. */
export function lineText(parts: LinePart[]): string {
  let out = ''
  for (const p of parts) out += (p.joinsPrev ? '' : ' ') + p.text
  return out.replace(/\s+/g, ' ').trim()
}

function splitLines(page: RawPage): Scratch[] {
  const lines: Scratch[] = []
  let cur: Scratch | null = null
  let prevRight = 0
  let prevText = ''
  page.items.forEach((it, item) => {
    if (it.str === '') {
      if (it.hasEOL) cur = null
      return
    }
    if (cur && Math.abs(it.y - cur.y) > LINE_SHIFT * Math.max(it.h, cur.h)) cur = null
    let joinsPrev = false
    if (cur) {
      const gap = it.x - prevRight
      joinsPrev = !/\s$/.test(prevText) && !/^\s/.test(it.str) && gap <= WORD_GAP * Math.max(it.h, cur.h)
      cur.h = Math.max(cur.h, it.h)
    } else {
      cur = { page: page.index, parts: [], x: it.x, y: it.y, h: it.h }
      lines.push(cur)
    }
    cur.parts.push({ item, start: 0, end: it.str.length, text: it.str, joinsPrev })
    prevRight = it.x + it.w
    prevText = it.str
    if (it.hasEOL) cur = null
  })
  return lines.filter((l) => lineText(l.parts) !== '')
}

const key = (text: string) => text.replace(/\d/g, '#').replace(/\s+/g, ' ')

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
    for (const [l, k] of candidates) {
      const n = pagesWithKey.get(k)!
      if (/^#+$/.test(k) || (n >= 3 && n >= pages.length / 2)) skip.add(l)
    }
  }

  const lines: Line[] = []
  let prev: Scratch | null = null
  for (const scratch of perPage.flat()) {
    if (skip.has(scratch)) continue
    if (prev) {
      const last = lines[lines.length - 1]
      if (prev.page === scratch.page) {
        const h = prev.h > 0 ? prev.h : scratch.h > 0 ? scratch.h : 1
        last.gapAfter = Math.abs(prev.y - scratch.y) / h
      }
    }
    lines.push({ page: scratch.page, parts: scratch.parts, x: scratch.x, h: scratch.h, gapAfter: 0 })
    prev = scratch
  }
  return { lines, skippedLines: skip.size }
}
