import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ClipQueue } from '../../src/player/ClipQueue'
import type { BufferEngine, Clip as Sound } from '../../src/tts/types'
import { docOf } from './helpers'

const DOC = docOf('Zero here.', 'One.', 'Two.', 'Three.', 'Four.', 'Five.')
const blobs = new Set<string>()
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

beforeEach(() => {
  blobs.clear()
  let n = 0
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => (blobs.add(`blob:${++n}`), `blob:${n}`))
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u) => void blobs.delete(u))
})

function setup() {
  const asked: { text: string; signal: AbortSignal; give(): void; fail(): void }[] = []
  const engine = {
    synthesize: (text: string, _: string, signal: AbortSignal) =>
      new Promise<Sound>((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')))
        asked.push({ text, signal, give: () => resolve({ samples: new Float32Array(200), sampleRate: 100 }), fail: () => reject(new Error('broken')) })
      }),
  } as unknown as BufferEngine
  const queue = new ClipQueue(DOC)
  queue.setVoice({ engine, id: 'one' })
  return {
    queue, engine,
    texts: () => asked.map((a) => a.text),
    last: () => asked.at(-1)!,
    give: async () => { asked.at(-1)!.give(); await settle() },
  }
}
const all = () => true

describe('ClipQueue', () => {
  it('asks for one clip at a time: the current one, then those ahead in order', async () => {
    const t = setup()
    const clip = t.queue.now({ s: 0, w: 1 })
    t.queue.ahead([1, 2], all)
    expect(t.texts()).toEqual(['here.'])
    for (let i = 0; i < 3; i++) await t.give()
    expect(t.texts()).toEqual(['here.', 'One.', 'Two.'])
    expect(clip.sound!.secs).toBe(2.25) // with the pause
    expect([...t.queue.durations.keys()]).toEqual([1, 2]) // whole sentences only
  })

  it('lets a waiting clip pass the one being made when it becomes urgent', async () => {
    const t = setup()
    const first = t.queue.now({ s: 0, w: -1 })
    t.queue.ahead([1, 2, 3], all)
    const started = t.last()
    const target = t.queue.now({ s: 3, w: -1 })
    expect(started.signal.aborted).toBe(true)
    await expect(first.done).rejects.toMatchObject({ name: 'AbortError' })
    expect(t.texts()).toEqual(['Zero here.', 'Three.'])
    await t.give()
    expect(target.sound).toBeDefined()
    expect(t.texts()).toHaveLength(2) // nothing is left of the old plan
  })

  it('keeps an urgent clip that is being made or is there', async () => {
    const t = setup()
    const clip = t.queue.now({ s: 0, w: -1 })
    expect(t.queue.now({ s: 0, w: 0 })).toBe(clip)
    await t.give()
    expect(t.queue.now({ s: 0, w: -1 })).toBe(clip)
    expect(t.texts()).toEqual(['Zero here.'])
  })

  it('leaves the others alone when the urgent clip is there', async () => {
    const t = setup()
    t.queue.now({ s: 0, w: -1 })
    await t.give()
    t.queue.ahead([1, 2], all)
    t.queue.now({ s: 0, w: -1 })
    expect(t.last().signal.aborted).toBe(false)
    await t.give()
    expect(t.texts()).toEqual(['Zero here.', 'One.', 'Two.'])
  })

  it('begins nothing new on hold, and keeps what is being made', async () => {
    const t = setup()
    t.queue.now({ s: 0, w: -1 })
    await t.give()
    t.queue.ahead([1, 2], all)
    t.queue.hold()
    await t.give()
    expect(t.texts()).toEqual(['Zero here.', 'One.'])
    t.queue.ahead([1, 2], all)
    expect(t.texts()).toEqual(['Zero here.', 'One.', 'Two.'])
  })

  it('goes on after a failure, and tries the failed one again when asked', async () => {
    const t = setup()
    const clip = t.queue.now({ s: 0, w: -1 })
    t.queue.ahead([1], all)
    t.last().fail()
    await expect(clip.done).rejects.toThrow('broken')
    await settle()
    await t.give()
    t.queue.now({ s: 0, w: -1 })
    expect(t.texts()).toEqual(['Zero here.', 'One.', 'Zero here.'])
  })

  it('lets go of clips that are not wanted, and of all but the playing one in another voice', async () => {
    const t = setup()
    for (const s of [0, 1, 2]) {
      t.queue.now({ s, w: -1 })
      await t.give()
    }
    t.queue.ahead([], (c) => c.s > 0)
    expect(blobs.size).toBe(2)
    t.queue.setVoice({ engine: t.engine, id: 'two' }, t.queue.now({ s: 2, w: -1 }))
    expect(blobs.size).toBe(1)
    expect(t.queue.durations.size).toBe(0)
    t.queue.now({ s: 2, w: -1 })
    expect(t.texts().at(-1)).toBe('Two.') // made anew in the new voice
    t.queue.clear()
    expect(blobs.size).toBe(0)
  })
})
