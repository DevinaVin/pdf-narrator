import type { BufferEngine } from './types'

/** Natural voices are fit for live listening up to this much work per second of speech. */
export const LIVE_OK_FACTOR = 0.6

/** Seconds of work per second of speech. The first text after loading is slow, so it is not counted. */
export async function measureRealtimeFactor(engine: BufferEngine, voiceId: string): Promise<number> {
  const { signal } = new AbortController()
  await engine.synthesize('Warming up the voice.', voiceId, signal)
  const start = performance.now()
  const { samples, sampleRate } = await engine.synthesize(
    'When the light reaches the leaf, the plant turns water and carbon dioxide into sugar.', voiceId, signal)
  return (performance.now() - start) / 1000 / (samples.length / sampleRate)
}
