// Turning a text of any length into one stretch of speech. Runs inside the Kokoro worker, except for
// joining the pieces that an export asks for one by one.
import { abortError } from './abort'
import { splitForVoice } from './voices'

export const SAMPLE_RATE = 24000

/** Thrown by `generate` for a text with more sounds than the model can read. */
export class TooLongError extends Error {
  constructor() {
    super('This text is too long to be spoken in one go')
  }
}

/** Whether these phonemes contain a sound, not just punctuation and stress marks. */
export const isPronounceable = (phonemes: string) => /[\p{Ll}\p{Lo}]/u.test(phonemes)

/**
 * Whether a word may have lost its end. The pronunciation library drops the rest of a word somewhere
 * between 142 and 244 sounds, depending on the word. Real words and numbers stay under 100; long
 * runs of digits, capitals or symbols do not.
 */
export const hasEndlessWord = (phonemes: string) => /[\p{L}\p{M}]{120}/u.test(phonemes)

const NOTHING_TO_SAY = 0.2 // seconds of silence for text such as "…"
const QUIET = 0.005 // samples below this are silence
const KEPT_SILENCE = 0.08 // seconds kept on each side of a join

/**
 * Speaks all of `text`. `generate` speaks one piece, or returns null when there is nothing to
 * pronounce in it.
 */
export async function speakText(
  text: string,
  generate: (piece: string) => Promise<Float32Array | null>,
  isCancelled: () => boolean,
): Promise<Float32Array> {
  const spoken: Float32Array[] = []
  const todo = splitForVoice(text)
  for (let piece = todo.shift(); piece !== undefined; piece = todo.shift()) {
    if (isCancelled()) throw abortError()
    try {
      const samples = await generate(piece)
      if (!samples) continue
      if (!samples.every(Number.isFinite)) throw new Error('The voice produced broken sound')
      spoken.push(samples)
    } catch (e) {
      if (!(e instanceof TooLongError)) throw e
      const smaller = splitForVoice(piece, Math.ceil(piece.length / 2))
      if (smaller.length < 2) throw e
      todo.unshift(...smaller)
    }
  }
  return spoken.length ? joinSpeech(spoken) : new Float32Array(NOTHING_TO_SAY * SAMPLE_RATE)
}

/**
 * Joins pieces of one sentence. Every piece starts and ends with silence, which would sound like
 * a full stop in the middle, so the silence at each join is shortened. The speech is untouched.
 */
export function joinSpeech(pieces: Float32Array[]): Float32Array {
  const isLoud = (s: number) => Math.abs(s) > QUIET
  const kept = Math.round(KEPT_SILENCE * SAMPLE_RATE)
  const parts = pieces.map((piece, i) => {
    const first = piece.findIndex(isLoud)
    if (first < 0) return piece
    const start = i === 0 ? 0 : Math.max(0, first - kept)
    const end = i === pieces.length - 1 ? piece.length : piece.findLastIndex(isLoud) + 1 + kept
    return piece.subarray(start, end)
  })
  const all = new Float32Array(parts.reduce((sum, p) => sum + p.length, 0))
  let at = 0
  for (const part of parts) {
    all.set(part, at)
    at += part.length
  }
  return all
}
