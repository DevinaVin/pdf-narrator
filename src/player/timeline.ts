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

/** The nearest sentence with something to say, from `s` on. `step` is 1 or -1. */
export function nearestSpoken(doc: DocText, s: number, step: number): number | null {
  for (; s >= 0 && s < doc.sentences.length; s += step) if (textFrom(doc, { s, w: 0 })) return s
  return null
}

/** Where reading from a place really starts: there, or at the next sentence when nothing is left to say in this one. */
export function startFrom(doc: DocText, p: Position): Position | null {
  if (textFrom(doc, p)) return p
  const next = nearestSpoken(doc, p.s + 1, 1) // after a bullet at the very end of a sentence
  return next === null ? null : { s: next, w: -1 }
}

/** Everything that is read aloud from a place on, or from the beginning. */
export function spokenFrom(doc: DocText, from: Position | null): { text: string; pause: number }[] {
  const parts: { text: string; pause: number }[] = []
  let at = startFrom(doc, from ?? { s: 0, w: -1 })
  while (at) {
    parts.push({ text: textFrom(doc, at), pause: pauseAfter(doc.sentences[at.s]) })
    const next = nearestSpoken(doc, at.s + 1, 1)
    at = next === null ? null : { s: next, w: -1 }
  }
  return parts
}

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
