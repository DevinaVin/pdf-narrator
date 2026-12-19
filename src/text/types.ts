import type { TextContent } from 'pdfjs-dist/types/src/display/api'

/**
 * One pdf.js text item, in the page's displayed orientation with the origin at the bottom-left
 * (y grows upward). For rotated pages this differs from the item's own transform in `textContent`.
 */
export interface RawItem { str: string; x: number; y: number; h: number; w: number; hasEOL: boolean }
/**
 * `items` holds every pdf.js TextItem of the page in stream order, empty ones
 * included, so `item` indexes line up with the TextItems of `textContent`.
 * `bottom` is the viewBox's lower y (0 when omitted); `width` and `height`
 * are the viewBox size in displayed orientation; `width` is always set by `extractPages`.
 * `pending` means that its text is still being recognised from a picture, and `scanned` that it was.
 */
export interface RawPage { index: number; width?: number; height: number; bottom?: number; items: RawItem[]; textContent?: TextContent; pending?: boolean; scanned?: boolean } // index 0-based
export interface Ref { page: number; item: number; start: number; end: number } // offsets in RawItem.str
/** A place in the file: a character of a text item. */
export interface WordRef { page: number; item: number; offset: number }
export interface Word { spoken: string; refs: Ref[] }       // >1 ref when dehyphenated across lines or split across items
export interface Sentence { words: Word[]; paragraphEnd: boolean }
/** `firstPending` is the first page whose text is not known yet, if there is one. */
export interface DocText { sentences: Sentence[]; pageCount: number; skippedLines: number; firstPending?: number }
/** Sentence index, and the index of a word in it. The player sends `w: -1` for a sentence read as a whole, with no word to mark. */
export interface Position { s: number; w: number }

export interface LinePart {
  item: number
  start: number
  end: number
  text: string
  /** True when this part continues the previous part's word (no whitespace, no visible gap). */
  joinsPrev: boolean
  /** Fake bold: the same text drawn again at practically the same spot. Spoken once; its refs go to the original's words. */
  repeat?: boolean
}
export interface Line {
  page: number
  /** x of the line's first text item, and the line's text height. */
  x: number
  /** Dominant (character-weighted) text height. */
  h: number
  parts: LinePart[]
  /** Baseline distance to the next kept line below it on the same page, in units of the smaller line height. 0 when there is none. */
  gapAfter: number
  /** The next kept line is higher on the same page: the reading order jumped to another column. */
  jumpAfter: boolean
}
