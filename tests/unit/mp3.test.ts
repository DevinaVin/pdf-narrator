import { describe, expect, it, vi } from 'vitest'
import { exportDoc } from '../../src/export/exportDoc'
import { encodeMp3, Mp3Stream } from '../../src/export/mp3'
import type { DocText } from '../../src/text/types'
import type { BufferEngine } from '../../src/tts/types'
import { docOf } from './helpers'

const RATE = 24000
const FRAME = 576 // samples, in MPEG-2 Layer III
const sine = (secs: number) => new Float32Array(Math.round(secs * RATE)).map((_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / RATE))
const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer())

/** Walks through the file frame by frame, so every byte has to be where a player expects it. */
function frames(bytes: Uint8Array) {
  let count = 0
  for (let at = 0; at < bytes.length; count++) {
    const [a, b, c, d] = bytes.subarray(at, at + 4)
    expect([a, b & 0xe0]).toEqual([0xff, 0xe0])
    expect((b >> 3) & 3, 'MPEG-2').toBe(2)
    expect((b >> 1) & 3, 'Layer III').toBe(1)
    expect(c >> 4, '64 kbps').toBe(8)
    expect((c >> 2) & 3, '24 kHz').toBe(1)
    expect(d >> 6, 'mono').toBe(3)
    at += (72 * 64000) / RATE + ((c >> 1) & 1)
    expect(at).toBeLessThanOrEqual(bytes.length)
  }
  return count
}
const secsOf = async (blob: Blob) => (frames(await bytesOf(blob)) * FRAME) / RATE
/** The encoder may add up to this much silence, to fill its last frames. */
const PADDING = 0.11

describe('encodeMp3', () => {
  it('makes a 24 kHz mono 64 kbps file as long as the sound', async () => {
    const blob = encodeMp3([sine(1)], RATE)
    expect(blob.type).toBe('audio/mpeg')
    const secs = await secsOf(blob)
    expect(secs).toBeGreaterThanOrEqual(1)
    expect(secs).toBeLessThan(1 + PADDING)
  })

  it('gives the same file however the sound is cut up', async () => {
    const whole = sine(2)
    const cuts = [0, 1, 1152, 1153, 5000, 5000, 30001, whole.length]
    const pieces = cuts.slice(1).map((end, i) => whole.subarray(cuts[i], end))
    expect(await bytesOf(encodeMp3(pieces, RATE))).toEqual(await bytesOf(encodeMp3([whole], RATE)))
  })

  it('does not grow with the number of short clips', async () => {
    const secs = await secsOf(encodeMp3(Array.from({ length: 200 }, () => sine(0.0101)), RATE))
    expect(secs).toBeGreaterThanOrEqual(200 * 0.0101 - 0.01)
    expect(secs).toBeLessThan(200 * 0.0101 + PADDING)
  })

  it('packs a long file away in pieces without losing any of it', async () => {
    const mp3 = new Mp3Stream(RATE, 5000)
    mp3.add(sine(3))
    expect(await bytesOf(mp3.finish())).toEqual(await bytesOf(encodeMp3([sine(3)], RATE)))
  })
})

const never = new AbortController().signal
/** A tenth of a second of sound for every character. */
function voice(each: (text: string) => void = () => {}) {
  const texts: string[] = []
  const engine = {
    kind: 'buffer', voices: () => [], onProgress: () => {}, ready: vi.fn(async () => {}),
    synthesize: async (text: string) => {
      texts.push(text)
      each(text)
      return { samples: new Float32Array(text.length * RATE * 0.1).fill(0.1), sampleRate: RATE }
    },
  } satisfies BufferEngine
  return { texts, engine }
}

describe('exportDoc', () => {
  it('makes every sentence in order, with progress', async () => {
    const { texts, engine } = voice()
    const progress = vi.fn()
    await exportDoc(docOf('One.', 'Two.', 'Three.'), engine, 'af_heart', null, progress, never)
    expect(texts).toEqual(['One.', 'Two.', 'Three.'])
    expect(progress.mock.calls).toEqual([[1, 3], [2, 3], [3, 3]])
  })

  it('pauses as the player does, but not after the last sentence', async () => {
    const doc = docOf('One.', 'Two.', 'Three.', 'Four.')
    doc.sentences[1].paragraphEnd = true
    const secs = await secsOf(await exportDoc(doc, voice().engine, 'af_heart', null, () => {}, never))
    const exact = (4 + 4 + 6 + 5) * 0.1 + 0.25 + 0.6 + 0.25
    expect(secs).toBeGreaterThanOrEqual(exact)
    expect(secs).toBeLessThan(exact + PADDING)
  })

  it('starts at the exact word', async () => {
    const { texts, engine } = voice()
    await exportDoc(docOf('Never this.', 'The cell divides fast.', 'Last.'), engine, 'af_heart', { s: 1, w: 2 }, () => {}, never)
    expect(texts).toEqual(['divides fast.', 'Last.'])
  })

  it('skips sentences with nothing to say, also when starting on one', async () => {
    const silent = { paragraphEnd: true, words: [{ spoken: '', refs: [] }] }
    const doc: DocText = docOf('One.', 'Two.')
    doc.sentences = [doc.sentences[0], silent, doc.sentences[1], silent]
    const { texts, engine } = voice()
    const progress = vi.fn()
    const blob = await exportDoc(doc, engine, 'af_heart', null, progress, never)
    expect(texts).toEqual(['One.', 'Two.'])
    expect(progress.mock.lastCall).toEqual([2, 2])
    expect(await secsOf(blob)).toBeLessThan(0.8 + 0.25 + PADDING)
    await exportDoc(doc, engine, 'af_heart', { s: 1, w: 0 }, () => {}, never)
    expect(texts).toEqual(['One.', 'Two.', 'Two.'])
  })

  it('asks for nothing more after it is stopped', async () => {
    const stop = new AbortController()
    const { texts, engine } = voice((text) => text === 'Two.' && stop.abort())
    const progress = vi.fn()
    await expect(exportDoc(docOf('One.', 'Two.', 'Three.'), engine, 'af_heart', null, progress, stop.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(texts).toEqual(['One.', 'Two.'])
    expect(progress).toHaveBeenCalledTimes(1)
  })

  it('stops while a long sentence is being encoded', async () => {
    const stop = new AbortController()
    const { engine } = voice(() => setTimeout(() => stop.abort()))
    await expect(exportDoc(docOf('x'.repeat(3000)), engine, 'af_heart', null, () => {}, stop.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('starts a voice that crashed again once, then gives up', async () => {
    let broken = 1
    const { texts, engine } = voice((text) => {
      if (text === 'Two.' && broken-- > 0) throw new Error('The natural voice stopped: lost')
    })
    await exportDoc(docOf('One.', 'Two.', 'Three.'), engine, 'af_heart', null, () => {}, never)
    expect(texts).toEqual(['One.', 'Two.', 'Two.', 'Three.'])
    expect(engine.ready).toHaveBeenCalledTimes(1)
    broken = 2
    await expect(exportDoc(docOf('One.', 'Two.'), engine, 'af_heart', null, () => {}, never)).rejects.toThrow('lost')
  })

  it('does not ask again after a network error', async () => {
    const { texts, engine } = voice(() => { throw new Error('Failed to fetch') })
    await expect(exportDoc(docOf('One.', 'Two.'), engine, 'af_heart', null, () => {}, never)).rejects.toThrow('fetch')
    expect(texts).toEqual(['One.'])
    expect(engine.ready).not.toHaveBeenCalled()
  })

  it('encodes at most half a second of sound at a time', async () => {
    const add = vi.spyOn(Mp3Stream.prototype, 'add')
    await exportDoc(docOf('x'.repeat(33), 'y'), voice().engine, 'af_heart', null, () => {}, never)
    const sizes = add.mock.calls.map(([samples]) => samples.length)
    add.mockRestore()
    expect(Math.max(...sizes)).toBe(RATE / 2)
    expect(sizes.reduce((a, b) => a + b)).toBeCloseTo((3.4 + 0.25) * RATE)
  })

  it('lets the page go on while it encodes', async () => {
    let turns = 0
    const timer = setInterval(() => turns++, 1)
    await exportDoc(docOf('x'.repeat(600)), voice().engine, 'af_heart', null, () => {}, never) // a minute of sound
    clearInterval(timer)
    expect(turns).toBeGreaterThan(10)
  })
})
