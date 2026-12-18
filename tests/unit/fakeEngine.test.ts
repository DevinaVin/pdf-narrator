import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { measureRealtimeFactor } from '../../src/tts/speedCheck'
import type { BufferEngine } from '../../src/tts/types'

const { signal } = new AbortController()

async function load(search: string) {
  vi.resetModules()
  vi.stubGlobal('location', { search })
  return (await import('../../src/tts/fakeEngine')).createFakeEngine
}

beforeEach(() => void vi.stubGlobal('window', {}))
afterEach(() => vi.unstubAllGlobals())

it('returns silence as long as the text and logs what it made', async () => {
  const engine = (await load('?engine=fake'))()
  await engine.ready()
  const clip = await engine.synthesize('Hello', 'af_heart', signal)
  expect(clip.samples.length / clip.sampleRate).toBeCloseTo(0.3)
  expect(clip.samples.every((s) => s === 0)).toBe(true)
  expect(window).toEqual({ __synth: [{ text: 'Hello', voiceId: 'af_heart' }] })
})

it('stops when aborted, before or during', async () => {
  const engine = (await load('?engine=fake'))()
  const stop = new AbortController()
  const clip = engine.synthesize('Hello', 'af_heart', stop.signal)
  stop.abort()
  await expect(clip).rejects.toMatchObject({ name: 'AbortError' })
  await expect(engine.synthesize('Hello', 'af_heart', stop.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(window).toEqual({})
})

it('refuses to run for real users', async () => {
  expect(await load('')).toThrow('?engine=fake')
})

it('measures speed without the warm-up', async () => {
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const synthesize = vi.fn(async () => {
    now += synthesize.mock.calls.length === 1 ? 3500 : 500 // milliseconds of work
    return { samples: new Float32Array(48000), sampleRate: 24000 }
  })
  expect(await measureRealtimeFactor({ synthesize } as unknown as BufferEngine, 'af_heart')).toBeCloseTo(0.25)
  expect(synthesize).toHaveBeenCalledTimes(2)
})
