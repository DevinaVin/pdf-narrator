import type { DocText, Position, Sentence } from '../text/types'

/** How long speech takes at normal speed, for sentences that have not been made yet. */
export const SECS_PER_CHAR = 0.065
/** Seconds of silence that belong to the sound of a sentence, and of the last one in a paragraph. */
export const SENTENCE_PAUSE = 0.25
export const PARAGRAPH_PAUSE = 0.6

export const pauseAfter = (sentence: Sentence) => (sentence.paragraphEnd ? PARAGRAPH_PAUSE : SENTENCE_PAUSE)

const join = (words: Sentence['words']) => words.map((w) => w.spoken).filter(Boolean).join(' ')

/** What is spoken from a word to the end of its sentence. A `w` of -1 stands for the whole sentence. */
export const textFrom = (doc: DocText, { s, w }: Position): string => join(doc.sentences[s]?.words.slice(Math.max(0, w)) ?? [])

/** Estimated seconds from the start of a sentence to one of its words. */
export function secsBefore(doc: DocText, { s, w }: Position): number {
  const before = join(doc.sentences[s].words.slice(0, Math.max(0, w)))
  return before ? (before.length + 1) * SECS_PER_CHAR : 0 // and the space after it
}

/**
 * The place `delta` seconds away. `durations` holds whole sentences at normal speed, with the pause
 * after them. In a sentence that is not in there, the only exact place is its start.
 */
export function seekBy(
  doc: DocText,
  durations: Map<number, number>,
  at: { s: number; offset: number },
  delta: number,
): { s: number; offset: number } {
  const lengthOf = (s: number) => durations.get(s) ?? textFrom(doc, { s, w: 0 }).length * SECS_PER_CHAR
  const last = doc.sentences.length - 1
  let s = at.s
  let offset = at.offset + delta
  while (offset < 0 && s > 0) offset += lengthOf(--s)
  while (offset >= lengthOf(s) && s < last) offset -= lengthOf(s++)
  return { s, offset: durations.has(s) ? Math.max(0, Math.min(offset, lengthOf(s))) : 0 }
}
