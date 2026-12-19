import { wordAt } from './segment'
import type { DocText, Position, WordRef } from './types'

/** Where a position is in the file itself, which stays true when its text is cut into sentences differently. */
export function refOf(doc: DocText, { s, w }: Position): WordRef {
  const { page, item, start } = doc.sentences[s].words[Math.max(0, w)].refs[0]
  return { page, item, offset: start }
}

/**
 * The word at a place in the file. If that text is not read (any more), the next word on the same page, or null without one.
 * The first word of a sentence stands for the whole sentence.
 */
export function placeOf(doc: DocText, ref: WordRef): Position | null {
  const found = wordAt(doc, ref) ?? nextOnPage(doc, ref)
  return found && { s: found.s, w: found.w || -1 }
}

function nextOnPage(doc: DocText, { page, item }: WordRef): Position | null {
  let next = Infinity
  for (const { words } of doc.sentences) {
    for (const { refs } of words) for (const r of refs) if (r.page === page && r.item > item) next = Math.min(next, r.item)
  }
  return wordAt(doc, { page, item: next, offset: 0 })
}

/** The same place in another text of the same file, or the next one that is read there. Null when nothing follows. */
export function movePlace(from: DocText, p: Position, to: DocText): Position | null {
  const ref = refOf(from, p)
  let place = placeOf(to, ref)
  for (let page = ref.page + 1; !place && page < to.pageCount; page++) place = placeOf(to, { page, item: -1, offset: 0 })
  return place
}

/** Whether nothing is spoken before this place. */
export function isStart(doc: DocText, { s, w }: Position): boolean {
  if (doc.firstPending !== undefined && doc.firstPending < refOf(doc, { s, w }).page) return false
  const silent = (words: { spoken: string }[]) => words.every((x) => !x.spoken)
  return silent(doc.sentences[s].words.slice(0, Math.max(0, w))) && doc.sentences.slice(0, s).every((x) => silent(x.words))
}
