import { lineText } from './cleanup'
import type { Line } from './types'

const PARAGRAPH_GAP = 1.5
/** A gap also has to exceed this multiple of the typical line gap, so double spacing is not a paragraph break. */
const TYPICAL_GAP_FACTOR = 1.35
/** Pages with fewer gaps than this borrow the document-wide typical gap. */
const MIN_GAPS_FOR_MEDIAN = 4
/** Without continuation evidence a page's typical gap may not exceed the document's by more than this. */
const PAGE_MEDIAN_CAP = 1.25
/** Share of lines after a gap of about the typical size (or larger) that start lowercase for the page to count as running prose. */
const CONTINUATION_SHARE = 0.3
/** Gaps at least this fraction of the typical gap count when looking for continuation evidence. */
const TYPICAL_GAP_MATCH = 0.9
const BULLET_INDENT_TOLERANCE = 0.25
const HEIGHT_CHANGE = 1.2

const BULLET_GLYPHS = /^[•·▪‣◦●○■□◆➢➤\uF0B7\uF0A7\uF0D8]+$/u
const SENTENCE_END = /[.!?:]["'\u201D\u2019)\]\u00BB]*$/u
const SENTENCE_START = /^["'\u201C\u2018(\[\u00AB]*\p{Lu}/u

/** A glyph that only marks a list item. */
export const isBulletGlyph = (text: string) => BULLET_GLYPHS.test(text)
const isDash = (text: string) => text === '-' || text === '\u2013'
const isLowercase = (text: string | undefined) => /^\p{Ll}/u.test(text ?? '')
const isSingleLetter = (text: string) => /^\p{L}$/u.test(text)

/** Lower median: with few gaps, one paragraph gap must not become the typical spacing. */
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)]

/** Paragraph-gap threshold (in line heights) per page. */
function gapThresholds(lines: Line[], firstTokens: string[]): Map<number, number> {
  const gaps = new Map<number, [number, boolean][]>() // page -> [gap, next line starts lowercase]
  const all: number[] = []
  lines.forEach((l, i) => {
    if (l.gapAfter <= 0) return
    all.push(l.gapAfter)
    const entry: [number, boolean] = [l.gapAfter, isLowercase(firstTokens[i + 1])]
    const list = gaps.get(l.page)
    if (list) list.push(entry)
    else gaps.set(l.page, [entry])
  })
  const docMedian = all.length >= MIN_GAPS_FOR_MEDIAN ? median(all) : undefined
  const out = new Map<number, number>()
  for (const [page, list] of gaps) {
    const own = median(list.map((g) => g[0]))
    const base = list.length >= MIN_GAPS_FOR_MEDIAN ? own : (docMedian ?? own)
    // Wrapped lines inside paragraphs say nothing about spacing: only lines after a gap of about
    // the typical size or larger count as evidence of running prose.
    const after = list.filter((g) => g[0] >= TYPICAL_GAP_MATCH * base)
    const continues = after.length > 0 && after.filter((g) => g[1]).length >= CONTINUATION_SHARE * after.length
    // No evidence: the gaps may be one-line paragraphs, so do not trust them as spacing.
    const typical = continues ? base : docMedian === undefined ? 0 : Math.min(base, docMedian * PAGE_MEDIAN_CAP)
    out.set(page, Math.max(PARAGRAPH_GAP, TYPICAL_GAP_FACTOR * typical))
  }
  return out
}

/** Whether another line on the same page also starts with a dash at about the same x: then the dashes are a list. */
function dashColumns(lines: Line[], firstTokens: string[]): (line: Line) => boolean {
  const xs = new Map<number, number[]>()
  lines.forEach((l, i) => {
    if (!isDash(firstTokens[i])) return
    const list = xs.get(l.page)
    if (list) list.push(l.x)
    else xs.set(l.page, [l.x])
  })
  for (const list of xs.values()) list.sort((a, b) => a - b)
  // first index with value >= v
  const lowerBound = (list: number[], v: number) => {
    let lo = 0
    let hi = list.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (list[mid] < v) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  return (line) => {
    const list = xs.get(line.page)
    if (!list) return false
    const tol = BULLET_INDENT_TOLERANCE * line.h
    // this line is one of the matches itself, so two or more mean another one exists
    return lowerBound(list, line.x + tol + 1e-9) - lowerBound(list, line.x - tol) >= 2
  }
}

/**
 * For each line, whether a new paragraph starts there and whether its first token is a list marker.
 * `firstTokens[i]` / `secondTokens[i]` are the texts of line i's first two tokens ('' when absent).
 */
export function paragraphBreaks(
  lines: Line[],
  firstTokens: string[],
  secondTokens: string[],
): { breaks: boolean[]; bullets: boolean[] } {
  const thresholds = gapThresholds(lines, firstTokens)
  const breaks: boolean[] = lines.map(() => false)
  const bullets: boolean[] = lines.map(() => false)
  const inDashList = dashColumns(lines, firstTokens)
  let item: { x: number | null } | null = null // inside a bullet item; x is the marker column when comparable
  lines.forEach((line, i) => {
    const first = firstTokens[i]
    const prev = i > 0 ? lines[i - 1] : null
    const sameFlow = !!prev && prev.page === line.page && !prev.jumpAfter
    // A dash that continues running prose ("units" / "– the smallest") is text, not a list marker,
    // unless other lines on the page start with a dash in the same column (a list).
    const proseDash =
      isDash(first) && sameFlow && item === null && !SENTENCE_END.test(lineText(prev!.parts)) &&
      Math.abs(line.x - prev!.x) <= BULLET_INDENT_TOLERANCE * line.h && isLowercase(secondTokens[i]) && !inDashList(line)
    if (isBulletGlyph(first) || (isDash(first) && !proseDash)) {
      bullets[i] = true
      breaks[i] = i > 0
      item = { x: line.x }
      return
    }
    if (!prev) return
    let b: boolean
    // A drop cap is a single letter followed by the rest of its word on the next line.
    if (isSingleLetter(lineText(prev.parts)) && isLowercase(first)) b = false
    else if (prev.h > 0 && line.h > 0 && Math.max(prev.h, line.h) / Math.min(prev.h, line.h) > HEIGHT_CHANGE) b = true
    else if (!sameFlow) {
      if (item) item.x = null // columns and pages have their own margins
      b = SENTENCE_START.test(first) && (item !== null || SENTENCE_END.test(lineText(prev.parts)))
    } else if (item?.x != null && line.x <= item.x + BULLET_INDENT_TOLERANCE * line.h) b = true
    else b = prev.gapAfter > thresholds.get(line.page)!
    if (b) item = null
    breaks[i] = b
  })
  return { breaks, bullets }
}
