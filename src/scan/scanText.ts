import type { TextContent } from 'pdfjs-dist/types/src/display/api'
import type { RawItem, RawPage } from '../text/types'

/** What the text recognition reports, in pixels from the top left of the picture. The parts of Tesseract's result that are used. */
interface Box { x0: number; y0: number; x1: number; y1: number }
export interface ScanWord { text: string; confidence: number; bbox: Box }
export interface ScanLine { words: ScanWord[]; confidence: number; baseline: Box; bbox: Box; rowAttributes: { rowHeight: number } }
export interface ScanBlock { paragraphs: { lines: ScanLine[] }[] }

/** Below these it is usually a drawing, a stain or a formula that came out as nonsense. Out of 100. */
const MIN_LINE = 45
const MIN_WORD = 20
/** Stamps of scanner apps and page numbers live this close to the top and bottom edge, as a share of the page. */
const EDGE = 0.08

/** Whether a page has nothing to read but a stamp or a page number, so that its text may be in a picture. */
export function looksScanned({ items, height, bottom = 0 }: RawPage): boolean {
  return !items.some((it) => it.str.trim() && it.y - bottom > height * EDGE && it.y - bottom < height * (1 - EDGE))
}

/** Specks, rules and the dots of a table of contents. */
const NOISE = /^[|¦_~.·…•\\`^*«»]+$/

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]

/**
 * The page with the recognised words in place of its own text, one item for each word and each space,
 * as if the PDF had contained them. Null when nothing was found besides what may stand at the edges.
 * `scale` is pixels per PDF unit; `rotate` and `view` are the page's own.
 */
export function withScanText(page: RawPage, blocks: ScanBlock[], scale: number, rotate: number, view: number[]): RawPage | null {
  const items: RawItem[] = []
  const content: unknown[] = []
  const unrotated = unrotate(rotate, view, page.width!, page.height)
  const angle = (rotate * Math.PI) / 180
  const add = (str: string, x: number, w: number, h: number, lineY: number, y: number, hasEOL: boolean) => {
    items.push({ str, x, y: lineY, h, w, hasEOL })
    const [tx, ty] = unrotated(x, y)
    const [cos, sin] = [Math.round(Math.cos(angle)), Math.round(Math.sin(angle))]
    content.push({ str, dir: 'ltr', width: w, height: h, transform: [h * cos, h * sin, -h * sin, h * cos, tx, ty], fontName: 'scan', hasEOL })
  }
  for (const { lines: all } of blocks.flatMap((b) => b.paragraphs ?? [])) {
    const lines = all
      .filter((l) => l.confidence >= MIN_LINE)
      .map((l) => ({ ...l, words: l.words.filter((w) => w.text.trim() && w.confidence >= MIN_WORD && !NOISE.test(w.text.trim())) }))
      .filter((l) => l.words.length)
    if (!lines.length) continue
    // One height for the paragraph: measured line by line it varies with the letters, which would look like headings.
    const h = median(lines.map((l) => l.rowAttributes?.rowHeight || l.bbox.y1 - l.bbox.y0)) / scale
    for (const { words, baseline: b } of lines) {
      // Scans are rarely straight: words follow the slope for the highlight, but count as one line.
      const slope = b.x1 > b.x0 ? (b.y1 - b.y0) / (b.x1 - b.x0) : 0
      const y = (px: number) => page.height - (b.y0 + slope * (px - b.x0)) / scale
      const lineY = y(words[0].bbox.x0)
      words.forEach(({ text, bbox }, i) => {
        const next = words[i + 1]?.bbox
        const [x, end] = [bbox.x0 / scale, bbox.x1 / scale]
        add(text.trim(), x, Math.max(end - x, 0.1), h, lineY, y(bbox.x0), !next)
        if (next) add(' ', end, Math.max(next.x0 / scale - end, 0.1), h, lineY, y(bbox.x1), false)
      })
    }
  }
  const found: RawPage = { ...page, items, pending: false, scanned: true }
  if (looksScanned(found)) return null
  const styles = { scan: { fontFamily: 'sans-serif', ascent: 0.9, descent: -0.2, vertical: false } }
  return { ...found, textContent: { items: content, styles, lang: 'en' } as unknown as TextContent }
}

/** From the displayed page (origin at the bottom left) back to the PDF's own coordinates. */
function unrotate(rotate: number, [x0, y0]: number[], w: number, h: number) {
  return (x: number, y: number): [number, number] => {
    switch (rotate) {
      case 90: return [x0 + h - y, y0 + x]
      case 180: return [x0 + w - x, y0 + h - y]
      case 270: return [x0 + y, y0 + w - x]
      default: return [x0 + x, y0 + y]
    }
  }
}
