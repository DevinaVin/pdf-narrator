import { isFake } from '../fakeMode'
import { abortError } from './abort'
import type { BufferEngine } from './types'
import { KOKORO_VOICES } from './voices'

type Log = { __synth?: { text: string; voiceId: string }[] }

/** Stands in for Kokoro in end-to-end tests: silence of a predictable length, and a log of what it made. */
export function createFakeEngine(): BufferEngine {
  if (!isFake) throw new Error('The fake voice runs only with ?engine=fake')
  return {
    kind: 'buffer',
    voices: () => KOKORO_VOICES,
    ready: async () => {},
    onProgress: () => {},
    async synthesize(text, voiceId, signal) {
      await new Promise((resolve) => setTimeout(resolve, signal.aborted ? 0 : 10))
      if (signal.aborted) throw abortError()
      ;((window as Log).__synth ??= []).push({ text, voiceId })
      const sampleRate = 24000
      return { samples: new Float32Array(Math.round(0.06 * Math.max(1, text.length) * sampleRate)), sampleRate }
    },
  }
}
