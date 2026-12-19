import { nextTask } from '../nextTask'
import { spokenFrom } from '../player/timeline'
import { isNetwork } from '../player/problems'
import type { DocText, Position } from '../text/types'
import { abortError } from '../tts/abort'
import type { BufferEngine } from '../tts/types'
import { Mp3Stream } from './mp3'

/**
 * Makes an MP3 of what would be read aloud, from a place on or of the whole document. The engine has
 * to be ready. Sound is encoded sentence by sentence and then dropped.
 */
export async function exportDoc(
  doc: DocText,
  engine: BufferEngine,
  voiceId: string,
  from: Position | null,
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal,
): Promise<Blob> {
  const parts = spokenFrom(doc, from)
  let mp3: Mp3Stream | null = null

  /** The page gets a turn after every half second of sound, which takes about 3 ms on a fast computer. */
  const encode = async (samples: Float32Array, sampleRate: number) => {
    mp3 ??= new Mp3Stream(sampleRate)
    const slice = sampleRate / 2
    for (let at = 0; at < samples.length; at += slice) {
      mp3.add(samples.subarray(at, at + slice))
      await nextTask()
      if (signal.aborted) throw abortError()
    }
  }

  for (const [i, { text, pause }] of parts.entries()) {
    const { samples, sampleRate } = await synthesize(text)
    await encode(samples, sampleRate)
    if (i < parts.length - 1) await encode(new Float32Array(Math.round(pause * sampleRate)), sampleRate)
    onProgress(i + 1, parts.length)
  }
  return (mp3 as Mp3Stream | null)?.finish() ?? new Blob([], { type: 'audio/mpeg' })

  async function synthesize(text: string) {
    try {
      return await engine.synthesize(text, voiceId, signal)
    } catch (e) {
      if (signal.aborted || isNetwork(e as Error)) throw e
      // The computer may have been asleep, which can cost the engine its graphics device.
      await engine.ready()
      return engine.synthesize(text, voiceId, signal)
    }
  }
}
