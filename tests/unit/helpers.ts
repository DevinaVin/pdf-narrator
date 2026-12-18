import type { DocText, RawItem, RawPage } from '../../src/text/types'
import { buildDocText } from '../../src/text/segment'
import { cleanupPages } from '../../src/text/cleanup'

export const PAGE_H = 792

/** A body line of text (or a positioned item). Body lines start at y=700 and step down 18. */
export type Entry = string | { str: string; y: number; x?: number; hasEOL?: boolean; h?: number }

export const item = (str: string, y: number, x = 72, hasEOL = true, h = 12): RawItem => ({ str, x, y, h, w: str.length * h * 0.5, hasEOL })

export function page(index: number, entries: Entry[], extra: Partial<RawPage> = {}): RawPage {
  let n = 0
  const items = entries.map((e) =>
    typeof e === 'string' ? item(e, 700 - 18 * n++) : item(e.str, e.y, e.x, e.hasEOL ?? true, e.h),
  )
  return { index, height: PAGE_H, items, ...extra }
}

export function build(pages: RawPage[], skipHeaders = true): DocText {
  const { lines, skippedLines } = cleanupPages(pages, { skipHeaders })
  return buildDocText(lines, pages.length, skippedLines)
}

export const spokenText = (s: { words: { spoken: string }[] }) =>
  s.words.map((w) => w.spoken).filter(Boolean).join(' ')
export const sentenceTexts = (d: DocText) => d.sentences.map(spokenText)

/** One sentence per text, the last one ending the paragraph. */
export const docOf = (...texts: string[]): DocText => ({
  pageCount: 1,
  skippedLines: 0,
  sentences: texts.map((text, i) => ({
    paragraphEnd: i === texts.length - 1,
    words: text.split(' ').map((spoken) => ({ spoken, refs: [] })),
  })),
})
