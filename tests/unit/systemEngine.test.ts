import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSystemEngine } from '../../src/tts/systemEngine'

class Utterance {
  voice?: unknown
  rate = 1
  lang = ''
  onstart?: () => void
  onend?: () => void
  onerror?: (e: { error: string }) => void
  constructor(public text: string) {}
}

class Synth extends EventTarget {
  list = [{ name: 'Samantha', lang: 'en-US', voiceURI: 'sam', localService: true }]
  speaking = false
  pending = false
  paused = false
  spoken: Utterance[] = []
  getVoices() { return this.list }
  speak(u: Utterance) { this.spoken.push(u); this.speaking = true }
  pause() { this.paused = true }
  resume() { this.paused = false }
  cancel = vi.fn(() => {
    this.speaking = false
    this.spoken.at(-1)?.onerror?.({ error: 'interrupted' })
  })
  finish() {
    const u = this.spoken.at(-1)!
    this.speaking = false
    u.onstart?.()
    u.onend?.()
  }
}

let synth: Synth
const { signal } = new AbortController()
const aborted = expect.objectContaining({ name: 'AbortError' })
const flush = () => vi.advanceTimersByTimeAsync(0)
/** Settles into a value that can be checked after time has passed, without an unhandled rejection. */
const outcome = (p: Promise<void>) => p.then(() => 'done', (e: Error) => e)

beforeEach(() => {
  vi.useFakeTimers()
  synth = new Synth()
  vi.stubGlobal('speechSynthesis', synth)
  vi.stubGlobal('SpeechSynthesisUtterance', Utterance)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('voices', () => {
  it('waits for voices that arrive late and tells of changes', async () => {
    const late = synth.list
    synth.list = []
    const engine = createSystemEngine()
    const changed = vi.fn()
    const stop = engine.onVoicesChanged(changed)
    const ready = outcome(engine.ready())
    expect(engine.voices()).toEqual([])
    synth.list = late
    synth.dispatchEvent(new Event('voiceschanged'))
    await vi.advanceTimersByTimeAsync(200)
    expect(await ready).toBe('done')
    expect(engine.voices().map((v) => v.id)).toEqual(['sam'])
    expect(changed).toHaveBeenCalledTimes(1)
    stop()
    synth.dispatchEvent(new Event('voiceschanged'))
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('stops waiting when the device has none, or no speech at all', async () => {
    synth.list = []
    const ready = outcome(createSystemEngine().ready())
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await ready).toBe('done')
    vi.stubGlobal('speechSynthesis', undefined)
    const engine = createSystemEngine()
    await engine.ready()
    expect(engine.voices()).toEqual([])
    await expect(engine.speak('Hi.', 'sam', 1, signal)).rejects.toThrow('not available')
  })
})

describe('speak', () => {
  const speak = (text = 'Hello there.', rate = 1, s = signal, id = 'sam') => outcome(createSystemEngine().speak(text, id, rate, s))

  it('resolves at the end', async () => {
    const result = speak()
    expect(synth.spoken[0]).toMatchObject({ text: 'Hello there.', voice: synth.list[0], rate: 1, lang: 'en-US' })
    synth.finish()
    expect(await result).toBe('done')
  })

  it('speaks long text in pieces with every word', async () => {
    const text = 'the cell divides and then grows '.repeat(20).trim()
    const result = speak(text)
    while (synth.speaking) {
      synth.finish()
      await flush()
    }
    expect(await result).toBe('done')
    expect(synth.spoken.length).toBeGreaterThan(2)
    expect(synth.spoken.map((u) => u.text).join('')).toBe(text)
  })

  it('clamps the rate', async () => {
    for (const rate of [99, 0, NaN]) {
      void speak('Hi.', rate)
      synth.finish()
      await flush()
    }
    expect(synth.spoken.map((u) => u.rate)).toEqual([10, 0.1, 1])
  })

  it('falls silent and rejects with AbortError when aborted', async () => {
    const stop = new AbortController()
    const result = speak('word '.repeat(200), 1, stop.signal)
    stop.abort('any reason')
    expect(synth.cancel).toHaveBeenCalledTimes(1)
    expect(await result).toEqual(aborted)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(synth.spoken).toHaveLength(1)
    expect(await speak('Hi.', 1, stop.signal)).toEqual(aborted)
    expect(synth.spoken).toHaveLength(1)
  })

  it('says nothing more when stopped between two pieces', async () => {
    const stop = new AbortController()
    const result = speak('word '.repeat(200), 1, stop.signal)
    synth.finish()
    stop.abort()
    expect(await result).toEqual(aborted)
    expect(synth.spoken).toHaveLength(1)
  })

  it('reports real errors, and a voice that is gone', async () => {
    const result = speak()
    synth.spoken[0].onerror!({ error: 'network' })
    expect(await result).toEqual(expect.objectContaining({ message: expect.stringContaining('network') }))
    expect(await speak('Hi.', 1, signal, 'gone')).toEqual(expect.objectContaining({ message: expect.stringContaining('not available') }))
  })

  it('moves on when the browser goes quiet without saying so', async () => {
    const result = speak()
    synth.spoken[0].onstart!()
    synth.speaking = false
    await vi.advanceTimersByTimeAsync(5000)
    expect(await result).toBe('done')
  })

  it('fails when speech never starts, instead of skipping the words', async () => {
    const result = speak()
    synth.speaking = false
    await vi.advanceTimersByTimeAsync(5000)
    expect(await result).toEqual(expect.objectContaining({ message: expect.stringContaining('did not start') }))
  })

  it('does not wait for ever for speech that claims to go on, but does while paused', async () => {
    const result = speak()
    const settled = vi.fn()
    void result.then(settled)
    synth.spoken[0].onstart!()
    synth.paused = true
    await vi.advanceTimersByTimeAsync(600_000)
    expect(settled).not.toHaveBeenCalled()
    synth.paused = false
    await vi.advanceTimersByTimeAsync(120_000)
    expect(settled).toHaveBeenCalledWith('done')
    expect(synth.cancel).toHaveBeenCalled() // frees the browser's queue for the next sentence
  })

  it('is replaced by a newer call, which a late abort of the old one leaves alone', async () => {
    const [old, newer] = [new AbortController(), new AbortController()]
    const first = speak('The old sentence.', 1, old.signal)
    const second = speak('The new sentence.', 1, newer.signal)
    expect(await first).toEqual(aborted)
    expect(synth.cancel).toHaveBeenCalledTimes(1)
    old.abort()
    expect(synth.cancel).toHaveBeenCalledTimes(1)
    expect(synth.spoken.map((u) => u.text)).toEqual(['The old sentence.', 'The new sentence.'])
    synth.finish()
    expect(await second).toBe('done')
  })

  it('replaces an old call that is between two pieces', async () => {
    const first = speak('word '.repeat(200))
    synth.finish()
    const second = speak('New.')
    expect(await first).toEqual(aborted)
    expect(synth.spoken.at(-1)!.text).toBe('New.')
    synth.finish()
    expect(await second).toBe('done')
    expect(synth.spoken).toHaveLength(2)
  })

  it('speaks even when the browser was left paused', async () => {
    synth.pause()
    const result = speak()
    expect(synth.paused).toBe(false)
    synth.finish()
    expect(await result).toBe('done')
  })

  it('speaks signs that have a name', async () => {
    for (const sign of ['%', '&', '@', '#']) {
      void speak(sign)
      synth.finish()
      await flush()
    }
    expect(synth.spoken.map((u) => u.text)).toEqual(['%', '&', '@', '#'])
  })

  it('picks the English voice when another language shares its address', async () => {
    synth.list.unshift({ name: 'Samantha', lang: 'fr-FR', voiceURI: 'sam', localService: true })
    void speak()
    expect(synth.spoken[0].lang).toBe('en-US')
    synth.finish()
  })

  it('has nothing to say for punctuation alone', async () => {
    expect(await speak(' … ')).toBe('done')
    expect(synth.spoken).toEqual([])
  })
})
