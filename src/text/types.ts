import type { TextContent } from 'pdfjs-dist/types/src/display/api'

/** One pdf.js text item. Coordinates are PDF user space (y grows upward). */
export interface RawItem { str: string; x: number; y: number; h: number; w: number; hasEOL: boolean }
/**
 * `items` holds every pdf.js TextItem of the page in stream order, empty ones
 * included, so `item` indexes line up with the TextItems of `textContent`.
 * `bottom` is the viewBox's lower y (0 when omitted); `height` is the viewBox height.
 */
export interface RawPage { index: number; height: number; bottom?: number; items: RawItem[]; textContent?: TextContent } // index 0-based
export interface Ref { page: number; item: number; start: number; end: number } // offsets in RawItem.str
export interface Word { spoken: string; refs: Ref[] }       // >1 ref when dehyphenated across lines or split across items
export interface Sentence { words: Word[]; paragraphEnd: boolean }
export interface DocText { sentences: Sentence[]; pageCount: number; skippedLines: number }
export interface Position { s: number; w: number }           // sentence index, word index in it

export interface LinePart {
  item: number
  start: number
  end: number
  text: string
  /** True when this part continues the previous part's word (no whitespace, no visible gap). */
  joinsPrev: boolean
}
export interface Line {
  page: number
  /** x of the line's first text item, and the line's text height. */
  x: number
  h: number
  parts: LinePart[]
  /** Baseline distance to the next kept line on the same page, in units of this line's height. 0 when there is none. */
  gapAfter: number
}
