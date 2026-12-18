import { lineText } from './cleanup'
import type { Line } from './types'

const PARAGRAPH_GAP = 1.5
/** A gap also has to exceed this multiple of the typical line gap, so double spacing is not a paragraph break. */
const TYPICAL_GAP_FACTOR = 1.35
/** Pages with fewer gaps than this borrow the document-wide typical gap. */
const MIN_GAPS_FOR_MEDIAN = 4
/** Without continuation evidence a page's typical gap may not exceed the document's by more than this. */
const PAGE_MEDIAN_CAP = 1.25
/** Share of lines after a gap that start lowercase for the page to count as running prose. */
const CONTINUATION_SHARE = 0.3
const BULLET_INDENT_TOLERANCE = 0.25
const HEIGHT_CHANGE = 1.2

const BULLET_GLYPHS = /^[•·▪‣◦●○■□◆➢➤\uF0B7\uF0A7\uF0D8]+$/u
const SENTENCE_END = /[.!?:]["'\u201D\u2019)\]\u00BB]*$/u
const SENTENCE_START = /^["'\u201C\u2018(\[\u00AB]*\p{Lu}/u

/** A token that only marks a list item: a glyph anywhere, or a lone dash as the first token of a line. */
export function isBulletToken(text: string, firstInLine: boolean): boolean {
  return BULLET_GLYPHS.test(text) || (firstInLine && (text === '-' || text === '\u2013'))
}

/** Lower median: with few gaps, one paragraph gap must not become the typical spacing. */
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)]

/** Paragraph-gap threshold (in line heights) per page. */
function gapThresholds(lines: Line[], firstTokens: string[]): Map<number, number> {
  const gaps = new Map<number, number[]>()
  const lower = new Map<number, [number, number]>() // page -> [lowercase starts, lines after a gap]
  const all: number[] = []
  lines.forEach((l, i) => {
    if (l.gapAfter <= 0) return
    all.push(l.gapAfter)
    const list = gaps.get(l.page)
    if (list) list.push(l.gapAfter)
    else gaps.set(l.page, [l.gapAfter])
    const c = lower.get(l.page) ?? [0, 0]
    c[1]++
    if (/^\p{Ll}/u.test(firstTokens[i + 1] ?? '')) c[0]++
    lower.set(l.page, c)
  })
  const docMedian = all.length >= MIN_GAPS_FOR_MEDIAN ? median(all) : undefined
  const out = new Map<number, number>()
  for (const [page, list] of gaps) {
    const base = list.length >= MIN_GAPS_FOR_MEDIAN ? median(list) : (docMedian ?? median(list))
    const [lowercase, total] = lower.get(page)!
    const continues = lowercase >= CONTINUATION_SHARE * total
    // No evidence of running prose: the gaps may be one-line paragraphs, so do not trust them as spacing.
    const typical = continues ? base : docMedian === undefined ? 0 : Math.min(base, docMedian * PAGE_MEDIAN_CAP)
    out.set(page, Math.max(PARAGRAPH_GAP, TYPICAL_GAP_FACTOR * typical))
  }
  return out
}

/** For each line, whether a new paragraph starts there. `firstTokens[i]` is the text of line i's first token. */
export function paragraphBreaks(lines: Line[], firstTokens: string[]): boolean[] {
  const thresholds = gapThresholds(lines, firstTokens)
  const breaks: boolean[] = lines.map(() => false)
  let item: { x: number | null } | null = null // inside a bullet item; x is the marker column when comparable
  lines.forEach((line, i) => {
    const first = firstTokens[i]
    if (isBulletToken(first, true)) {
      breaks[i] = i > 0
      item = { x: line.x }
      return
    }
    if (i === 0) return
    const prev = lines[i - 1]
    const sameFlow = prev.page === line.page && !prev.jumpAfter
    let b: boolean
    if (prev.h > 0 && line.h > 0 && Math.max(prev.h, line.h) / Math.min(prev.h, line.h) > HEIGHT_CHANGE) b = true
    else if (!sameFlow) {
      if (item) item.x = null // columns and pages have their own margins
      b = SENTENCE_START.test(first) && (item !== null || SENTENCE_END.test(lineText(prev.parts)))
    } else if (item?.x != null && line.x <= item.x + BULLET_INDENT_TOLERANCE * line.h) b = true
    else b = prev.gapAfter > thresholds.get(line.page)!
    if (b) item = null
    breaks[i] = b
  })
  return breaks
}
