import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Player, type PlayerState } from '../../src/player/Player'
import { SECS_PER_CHAR } from '../../src/player/timeline'
import type { BufferEngine, Clip, LiveEngine } from '../../src/tts/types'
import type { DocText } from '../../src/text/types'
import { build, docOf, page } from './helpers'

/** An audio element whose clock the test moves by hand. Like a browser, it reports play and pause a moment later. */
class StubAudio extends EventTarget {
  static last: StubAudio
  static refuse = false
  #src = ''
  #time = 0
  paused = true
  ended = false
  error: unknown = null
  seekable = true
  playbackRate = 1
  defaultPlaybackRate = 1
  preservesPitch = false
  plays: string[] = []
  constructor() {
    super()
    StubAudio.last = this
  }
  get src() { return this.#src }
  set src(url: string) {
    this.#src = url
    this.paused = true
    this.ended = false
    this.#time = 0
    this.playbackRate = this.defaultPlaybackRate
  }
  get currentTime() { return this.#time }
  set currentTime(t: number) {
    if (!this.seekable) return
    this.#time = t
    this.ended = false
  }
  removeAttribute() { this.#src = '' }
  load() {}
  play(): Promise<void> {
    if (StubAudio.refuse) return Promise.reject(new DOMException('no gesture', 'NotAllowedError'))
    this.plays.push(this.#src)
    this.paused = false
    this.#later('play')
    return Promise.resolve()
  }
  pause() {
    if (this.paused) return
    this.paused = true
    this.#later('pause')
  }
  #later(type: string) {
    queueMicrotask(() => this.dispatchEvent(new Event(type)))
  }
  finish() {
    this.paused = this.ended = true
    this.dispatchEvent(new Event('pause'))
    this.dispatchEvent(new Event('ended'))
  }
}

interface Call { text: string; voiceId: string; signal: AbortSignal; give(secs?: number): void; fail(message: string): void }

/** Hands out a clip only when the test says so, unless `auto` is set. */
function stubEngine({ auto = true, secs = (text: string) => text.length * 0.1 } = {}) {
  const calls: Call[] = []
  const engine = {
    kind: 'buffer' as const,
    voices: () => [],
    ready: vi.fn(async () => {}),
    onProgress: () => {},
    broken: null as string | null,
    synthesize: (text: string, voiceId: string, signal: AbortSignal) =>
      new Promise<Clip>((resolve, reject) => {
        const give = (s = secs(text)) => resolve({ samples: new Float32Array(Math.round(s * 100)).fill(0.5), sampleRate: 100 })
        signal.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')))
        calls.push({ text, voiceId, signal, give, fail: (m) => reject(new Error(m)) })
        if (engine.broken) reject(new Error(engine.broken))
        else if (auto) give()
      }),
  }
  return Object.assign(engine satisfies BufferEngine, { calls })
}

/** Works on one request at a time, like the real worker: what it has begun it finishes, even when nobody wants it any more. */
function serialEngine() {
  const asked: string[] = []
  const begun: string[] = []
  const waiting: { text: string; finish(): void }[] = []
  let busy: (typeof waiting)[number] | undefined
  const next = () => {
    busy = waiting.shift()
    if (busy) begun.push(busy.text)
  }
  const engine: BufferEngine = {
    kind: 'buffer', voices: () => [], ready: async () => {}, onProgress: () => {},
    synthesize: (text, _, signal) =>
      new Promise<Clip>((resolve, reject) => {
        asked.push(text)
        const job = { text, finish: () => resolve({ samples: new Float32Array(500), sampleRate: 100 }) }
        signal.addEventListener('abort', () => {
          if (waiting.includes(job)) waiting.splice(waiting.indexOf(job), 1)
          reject(new DOMException('Stopped', 'AbortError'))
        })
        waiting.push(job)
        if (!busy) next()
      }),
  }
  const step = async () => {
    busy?.finish()
    await settle() // the page may ask for more before the worker looks at its queue
    next()
    await settle()
  }
  return Object.assign(engine, { asked, begun, step })
}

function stubLive() {
  const calls: { text: string; voiceId: string; rate: number; signal: AbortSignal; end(): void; fail(e: Error): void }[] = []
  const engine: LiveEngine = {
    kind: 'live',
    voices: () => [],
    speak: (text, voiceId, rate, signal) =>
      new Promise<void>((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')))
        calls.push({ text, voiceId, rate, signal, end: resolve, fail: reject })
      }),
  }
  return Object.assign(engine, { calls })
}

const blobs = new Map<string, Blob>()
/** The moment of silence that gets the element its permission, 0.1 s long. */
const isSilence = (b?: Blob) => b?.size === 44 + 2400 * 2
const handlers = new Map<string, (() => void) | null>()
const players: Player[] = []
let count = 0

beforeEach(() => {
  count = 0
  blobs.clear()
  handlers.clear()
  StubAudio.refuse = false
  vi.stubGlobal('Audio', StubAudio)
  vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => (blobs.set(`blob:${++count}`, b as Blob), `blob:${count}`))
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u) => void blobs.delete(u))
  vi.stubGlobal('MediaMetadata', class { title: string; constructor(init: { title: string }) { this.title = init.title } })
  vi.stubGlobal('navigator', { mediaSession: { metadata: null, setActionHandler: (a: string, h: () => void) => void handlers.set(a, h) } })
})
afterEach(() => {
  players.splice(0).forEach((p) => p.destroy())
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

const DOC = docOf('The cell divides fast.', 'It grows.', 'It rests for a long while.', 'Then it wakes.', 'It divides again.', 'And so on.', 'The end.')

function setup(engine: BufferEngine | LiveEngine = stubEngine(), doc: DocText = DOC, rate = 1) {
  const player = new Player(doc, engine, { voiceId: 'one', rate, title: 'notes.pdf' })
  players.push(player)
  const log = { spoken: [] as string[], voices: [] as string[], states: [] as PlayerState[], at: [] as string[], errors: [] as string[] }
  const on = (type: string, fn: (detail: never) => void) => player.addEventListener(type, (e) => fn((e as CustomEvent).detail as never))
  on('clipstart', (d: { text: string; voiceId: string }) => { log.spoken.push(d.text); log.voices.push(d.voiceId) })
  on('state', (s: PlayerState) => log.states.push(s))
  on('position', (p: { s: number; w: number }) => log.at.push(`${p.s}:${p.w}`))
  on('error', (e: Error) => log.errors.push(e.message))
  return { player, log, audio: StubAudio.last }
}

describe('reading', () => {
  it('starts at the clicked word and goes on with whole sentences', async () => {
    const { player, log, audio } = setup()
    player.playFrom({ s: 0, w: 2 })
    expect(log.at).toEqual(['0:2']) // at once, before there is sound
    await settle()
    audio.finish()
    await settle()
    expect(log.spoken).toEqual(['divides fast.', 'It grows.'])
    expect(log.at).toEqual(['0:2', '1:-1']) // no word is marked in a sentence that nobody clicked
    expect(log.states).toEqual(['loading', 'playing'])
  })

  it('makes three sentences ahead, and not the same one twice', async () => {
    const engine = stubEngine()
    const { player, audio } = setup(engine)
    player.resume()
    await settle()
    expect(engine.calls.map((c) => c.text)).toEqual(DOC.sentences.slice(0, 4).map((s) => s.words.map((w) => w.spoken).join(' ')))
    audio.finish()
    await settle()
    expect(engine.calls).toHaveLength(5)
  })

  it('goes from sentence to sentence without timers, animation frames or a visible page', async () => {
    const forbidden = () => { throw new Error('a hidden tab would stall here') }
    for (const name of ['setTimeout', 'setInterval', 'requestAnimationFrame', 'requestIdleCallback']) vi.stubGlobal(name, forbidden)
    const { player, log, audio } = setup()
    player.resume()
    await settle()
    audio.finish()
    expect(audio.paused).toBe(false) // already playing the next one, before anything else could run
    for (let i = 0; i < 6; i++) {
      await settle()
      audio.finish()
    }
    await settle()
    expect(log.spoken).toHaveLength(7)
    expect(log.states.at(-1)).toBe('ended')
  })

  it('has the pause after a sentence in the sound itself', async () => {
    const { player } = setup(stubEngine({ secs: () => 2 }), docOf('One.', 'Two.'))
    player.resume()
    await settle()
    const secs = [...blobs.values()].filter((b) => !isSilence(b)).map((b) => (b.size - 44) / 2 / 100)
    expect(secs).toEqual([2.25, 2.6])
  })

  it('skips sentences without spoken text', async () => {
    const doc = docOf('One.', '•', 'Two.', '•')
    doc.sentences[1].words[0].spoken = doc.sentences[3].words[0].spoken = ''
    const { player, log, audio } = setup(stubEngine(), doc)
    player.playFrom({ s: 1, w: 0 })
    await settle()
    expect(log.spoken).toEqual(['Two.'])
    player.prevSentence()
    await settle()
    player.nextSentence()
    await settle()
    expect(log.spoken).toEqual(['Two.', 'One.', 'Two.'])
    audio.finish()
    await settle()
    expect(log.states.at(-1)).toBe('ended')
  })

  it('ends, and play starts again from the beginning', async () => {
    const { player, log, audio } = setup(stubEngine(), docOf('One.', 'Two.'))
    player.playFrom({ s: 1, w: 0 })
    await settle()
    audio.finish()
    expect(log.states.at(-1)).toBe('ended')
    player.resume()
    await settle()
    expect(log.spoken).toEqual(['Two.', 'One.'])
    expect(log.states.at(-1)).toBe('playing')
  })

  it('starts again when the current word is clicked again', async () => {
    const { player, log, audio } = setup()
    player.playFrom({ s: 0, w: 2 })
    await settle()
    audio.currentTime = 0.9
    player.playFrom({ s: 0, w: 2 })
    await settle()
    expect(audio.currentTime).toBe(0)
    expect(log.spoken).toEqual(['divides fast.', 'divides fast.'])
  })

  it('keeps only a few clips', async () => {
    const { player, audio } = setup(stubEngine(), docOf(...Array.from({ length: 60 }, (_, i) => `Sentence ${i}.`)))
    player.resume()
    for (let i = 0; i < 50; i++) {
      await settle()
      audio.finish()
    }
    await settle()
    expect(blobs.size).toBeLessThan(12)
    player.destroy()
    expect(blobs.size).toBe(0)
  })
})

describe('pausing', () => {
  it('goes on from the same place in the sentence', async () => {
    const { player, log, audio } = setup()
    player.resume()
    await settle()
    audio.currentTime = 1.3
    player.pause()
    expect(audio.paused).toBe(true)
    expect(log.states.at(-1)).toBe('paused')
    player.resume()
    await settle()
    expect(audio.currentTime).toBe(1.3)
    expect(log.states.at(-1)).toBe('playing')
    expect(log.spoken).toHaveLength(1)
  })

  it('can be paused again in the same moment', async () => {
    const { player, log, audio } = setup()
    player.resume()
    await settle()
    player.pause()
    await settle()
    log.states.length = 0
    player.resume()
    player.pause()
    expect(audio.paused).toBe(true)
    await settle()
    expect(log.states).toEqual(['loading', 'paused']) // never 'playing', although the browser said yes to play()
    player.resume()
    await settle()
    expect(log.states.at(-1)).toBe('playing')
  })

  it('stays silent when paused before the clip was ready', async () => {
    const engine = stubEngine({ auto: false })
    const { player, log } = setup(engine)
    player.resume()
    player.pause()
    engine.calls[0].give()
    await settle()
    expect(log.spoken).toEqual([])
    expect(log.states).toEqual(['loading', 'paused'])
    player.resume()
    engine.calls.at(-1)!.give()
    await settle()
    expect(log.spoken).toEqual(['The cell divides fast.'])
  })

  it('shows when something else pauses or restarts the sound', async () => {
    const { player, log, audio } = setup()
    player.resume()
    await settle()
    audio.pause() // headphones unplugged
    await settle()
    expect(log.states.at(-1)).toBe('paused')
    void audio.play()
    await settle()
    expect(log.states.at(-1)).toBe('playing')
  })
})

describe('starting without permission', () => {
  it('starts the sound element inside the click, before the voice is ready', async () => {
    const engine = stubEngine({ auto: false })
    const { player, log, audio } = setup(engine)
    player.resume()
    expect(audio.plays).toHaveLength(1) // silence
    audio.finish()
    expect(log.states).toEqual(['loading']) // the end of the silence means nothing
    engine.calls[0].give()
    await settle()
    expect(log.spoken).toHaveLength(1)
    expect(audio.plays).toHaveLength(2)
  })

  it('does so for a device voice too, since a natural one may follow without a click', () => {
    const { player, audio } = setup(stubLive())
    player.resume()
    expect(audio.plays).toHaveLength(1)
  })

  it('is paused when the browser refuses to play', async () => {
    StubAudio.refuse = true
    const { player, log } = setup()
    player.resume()
    await settle()
    expect(log.states).toEqual(['loading', 'paused'])
    expect(log.spoken).toEqual([])
    expect(log.errors).toEqual([])
    StubAudio.refuse = false
    player.resume()
    await settle()
    expect(log.states.at(-1)).toBe('playing')
  })
})

describe('moving', () => {
  const TEN = docOf(...'abcdefgh'.split('').map((c) => c.repeat(99) + '.')) // 10 s each, and the pause
  const ten = (opts = {}) => setup(stubEngine({ secs: () => 10, ...opts }), TEN)

  it('seeks within a clip that is there', async () => {
    const { player, log, audio } = ten()
    player.playFrom({ s: 1, w: 0 })
    await settle()
    audio.currentTime = 9
    player.skip(10)
    await settle()
    expect(log.at.at(-1)).toBe('2:-1')
    expect(audio.currentTime).toBeCloseTo(8.75) // 19 s minus 10 s and the pause
    player.skip(-10)
    await settle()
    expect(log.at.at(-1)).toBe('1:-1')
    expect(audio.currentTime).toBeCloseTo(9)
    player.skip(-5)
    expect(audio.currentTime).toBeCloseTo(4)
    expect(log.at.at(-1)).toBe('1:-1')
  })

  it('adds up quick skips and plays only the last target', async () => {
    const { player, log, audio } = ten({ auto: false })
    player.resume()
    for (let i = 0; i < 4; i++) player.skip(10)
    await settle()
    expect(log.spoken).toEqual([])
    player.skip(-10)
    const engine = stubEngine({ secs: () => 10 })
    player.setVoice('two', engine) // gives every clip at once
    await settle()
    expect(log.spoken).toEqual([TEN.sentences[4].words[0].spoken]) // 30 s at about 6.5 s a sentence
    expect(audio.paused).toBe(false)
  })

  it('adds up every one of several skips in one moment, also inside one long sentence', async () => {
    const doc = docOf('One.', 'a'.repeat(900) + '.', 'End.')
    const { player, log, audio } = setup(stubEngine({ secs: (t) => (t.length > 10 ? 60 : 4.75) }), doc)
    player.resume()
    await settle()
    for (let i = 0; i < 3; i++) player.skip(10)
    await settle()
    expect([log.at.at(-1), audio.currentTime]).toEqual(['1:-1', 25])
    for (let i = 0; i < 3; i++) player.skip(10)
    expect(audio.currentTime).toBe(55)
  })

  it('sets the place again for a browser that ignores it before it knows the sound', async () => {
    const { player, audio } = ten()
    player.resume()
    await settle()
    audio.currentTime = 9
    audio.seekable = false
    player.skip(10)
    await settle()
    expect(audio.currentTime).toBe(0)
    audio.seekable = true
    audio.dispatchEvent(new Event('loadedmetadata'))
    expect(audio.currentTime).toBeCloseTo(8.75)
  })

  it('never plays a clip that arrives after the reader moved on', async () => {
    const engine = stubEngine({ auto: false })
    const { player, log } = setup(engine)
    player.playFrom({ s: 0, w: 0 })
    const [late] = engine.calls
    player.playFrom({ s: 5, w: 0 })
    late.give()
    await settle()
    expect(log.spoken).toEqual([])
    engine.calls.find((c) => c.text === 'And so on.')!.give()
    await settle()
    expect(log.spoken).toEqual(['And so on.'])
  })

  it('makes the clicked sentence before anything still waiting', () => {
    const engine = stubEngine({ auto: false })
    const { player } = setup(engine)
    player.playFrom({ s: 0, w: 0 })
    player.playFrom({ s: 0, w: 2 })
    const waiting = engine.calls.filter((c) => !c.signal.aborted).map((c) => c.text)
    expect(waiting[0]).toBe('divides fast.')
  })

  it('counts from the start of the sentence when only its end was read', async () => {
    const doc = docOf('aaaa '.repeat(40).trim() + '.', 'Next.')
    const { player, log, audio } = setup(stubEngine({ secs: (t) => t.length * SECS_PER_CHAR }), doc)
    player.playFrom({ s: 0, w: 36 }) // 11.7 s in
    await settle()
    audio.currentTime = 0.5
    player.skip(-10)
    await settle()
    expect(log.spoken.at(-1)).toBe(doc.sentences[0].words.map((w) => w.spoken).join(' '))
    expect(log.at.at(-1)).toBe('0:-1')
    expect(audio.currentTime).toBe(0)
  })

  it('goes forward, never back, inside a sentence of unknown length', async () => {
    const doc = docOf('aaaa '.repeat(80).trim() + '.', 'Next.')
    const { player, log, audio } = setup(stubEngine({ secs: (t) => t.length * SECS_PER_CHAR }), doc)
    player.playFrom({ s: 0, w: 10 })
    await settle()
    audio.currentTime = 2
    player.skip(10)
    expect(audio.currentTime).toBeCloseTo(12)
    expect(log.spoken).toHaveLength(1)
  })

  it('stays at the start, and stops at the end', async () => {
    const { player, log, audio } = ten()
    player.resume()
    await settle()
    audio.currentTime = 3
    player.skip(-10)
    await settle()
    expect([log.at.at(-1), audio.currentTime]).toEqual(['0:-1', 0])
    player.playFrom({ s: 7, w: 0 })
    await settle()
    player.skip(10)
    player.skip(10)
    expect(log.states.at(-1)).toBe('ended')
    expect(audio.paused).toBe(true)
  })

  it('goes back to the previous sentence only near the start of this one', async () => {
    const { player, log, audio } = ten()
    player.playFrom({ s: 2, w: 0 })
    await settle()
    audio.currentTime = 3
    player.prevSentence()
    await settle()
    expect([log.at.at(-1), audio.currentTime]).toEqual(['2:-1', 0])
    player.prevSentence()
    player.prevSentence()
    expect(log.at.at(-1)).toBe('0:-1')
    player.nextSentence()
    expect(log.at.at(-1)).toBe('1:-1')
  })

  it('moves silently while paused', async () => {
    const { player, log } = ten()
    player.resume()
    await settle()
    player.pause()
    player.skip(10)
    player.nextSentence()
    await settle()
    expect(log.spoken).toHaveLength(1)
    expect(log.states.at(-1)).toBe('paused')
    player.resume()
    await settle()
    expect(log.spoken.at(-1)).toBe(TEN.sentences[1].words[0].spoken)
  })
})

describe('the order of work', () => {
  const said = (s: number) => DOC.sentences[s].words.map((w) => w.spoken).join(' ')

  it('makes the target of quick skips next, though it was already waiting as look-ahead', async () => {
    const engine = serialEngine()
    const { player, log } = setup(engine)
    player.resume()
    for (let i = 0; i < 3; i++) player.nextSentence()
    await engine.step()
    expect(engine.begun).toEqual([said(0), said(3)])
    await engine.step()
    expect(log.spoken).toEqual([said(3)])
  })

  it('asks for every sentence once, though each ends while a later one is being made', async () => {
    const engine = serialEngine()
    const { player, log, audio } = setup(engine)
    player.resume()
    await engine.step()
    for (let i = 0; i < DOC.sentences.length; i++) {
      await engine.step()
      audio.finish()
      await settle()
    }
    expect(log.states.at(-1)).toBe('ended')
    expect(log.spoken).toEqual(DOC.sentences.map((_, s) => said(s)))
    expect(engine.asked).toEqual(log.spoken)
  })

  it.each<[string, (p: Player) => void]>([
    ['next', (p) => p.nextSentence()],
    ['previous', (p) => p.prevSentence()],
    ['a click on the current word', (p) => p.playFrom({ s: 1, w: 0 })],
  ])('goes on with the clip being made when %s finds its own ready', async (_, act) => {
    const engine = serialEngine()
    const { player, audio } = setup(engine)
    player.resume()
    for (let i = 0; i < 3; i++) await engine.step()
    audio.finish() // the second one plays, the third is there, the fourth is being made
    act(player)
    for (let i = 0; i < 4; i++) await engine.step()
    expect(engine.asked.slice(0, 4)).toEqual([0, 1, 2, 3].map(said))
    expect(new Set(engine.asked).size).toBe(engine.asked.length)
  })

  it('begins nothing new while paused, and goes on when something else starts the sound again', async () => {
    const engine = serialEngine()
    const { player, audio } = setup(engine)
    player.resume()
    await engine.step()
    player.pause()
    await engine.step()
    await engine.step()
    expect(engine.asked).toEqual([said(0), said(1)])
    void audio.play() // a button on the headphones
    await settle()
    expect(engine.asked).toEqual([said(0), said(1), said(2)])
  })

  it('keeps a target that is already being made', async () => {
    const engine = serialEngine()
    const { player, log } = setup(engine)
    player.resume()
    await engine.step() // now it makes the second sentence
    player.nextSentence()
    await engine.step()
    expect(engine.begun.slice(0, 2)).toEqual([said(0), said(1)])
    expect(log.spoken).toEqual([said(0), said(1)])
  })

  it('lets a preview go before the look-ahead, and takes that up again on resume', async () => {
    const engine = serialEngine()
    const { player } = setup(engine)
    player.resume()
    await engine.step()
    player.pause()
    const preview = setup(engine, docOf('Sample.'))
    preview.player.resume()
    await engine.step()
    expect(engine.begun).toEqual([said(0), said(1), 'Sample.'])
    await engine.step()
    expect(preview.log.spoken).toEqual(['Sample.'])
    preview.player.destroy()
    player.resume()
    await engine.step()
    expect(engine.begun.slice(3)).toEqual([said(2), said(3)])
  })
})

describe('changing speed and voice', () => {
  it('forgets how long sentences took in the voice before', async () => {
    const doc = docOf('a'.repeat(100) + '.', 'b'.repeat(100) + '.', 'End.')
    const { player, log, audio } = setup(stubEngine({ secs: () => 10 }), doc)
    player.resume()
    await settle()
    audio.currentTime = 5
    const slow = stubEngine({ auto: false })
    player.setVoice('two', slow)
    player.skip(10)
    slow.calls.at(-1)!.give(20)
    await settle()
    expect([log.at.at(-1), audio.currentTime]).toEqual(['1:-1', 0])
  })

  it('changes the speed of the clip that is playing, and of the next', async () => {
    const { player, log, audio } = setup()
    player.resume()
    await settle()
    player.setRate(1.5)
    expect(audio.playbackRate).toBe(1.5)
    expect(audio.preservesPitch).toBe(true)
    audio.finish()
    await settle()
    expect(audio.playbackRate).toBe(1.5)
    expect(log.spoken).toEqual(['The cell divides fast.', 'It grows.'])
  })

  it('changes the voice from the next sentence, without a repeat', async () => {
    const { player, log, audio } = setup()
    player.resume()
    await settle()
    audio.currentTime = 1
    player.setVoice('two')
    expect([audio.paused, audio.currentTime]).toEqual([false, 1])
    audio.finish()
    await settle()
    expect(log.spoken).toEqual(['The cell divides fast.', 'It grows.'])
    expect(log.voices).toEqual(['one', 'two'])
    player.prevSentence()
    await settle()
    expect(log.voices.at(-1)).toBe('two') // the old voice does not come back
  })

  it('still skips exactly within the sentence that goes on in the old voice', async () => {
    const { player, log, audio } = setup(stubEngine({ secs: () => 30 }))
    player.resume()
    await settle()
    audio.currentTime = 8
    player.setVoice('two')
    player.skip(10)
    expect(audio.currentTime).toBeCloseTo(18)
    player.skip(-10)
    expect(audio.currentTime).toBeCloseTo(8)
    expect(log.spoken).toHaveLength(1)
  })

  it('uses the new voice at once for a sentence that has no sound yet', async () => {
    const engine = stubEngine({ auto: false })
    const { player, log } = setup(engine)
    player.resume()
    player.setVoice('two')
    engine.calls.forEach((c) => c.give())
    await settle()
    expect(log.voices).toEqual(['two'])
  })

  it('does not start sound when paused, and finishes the sentence in the old voice', async () => {
    const { player, log, audio } = setup()
    player.setVoice('two')
    await settle()
    expect(log.states).toEqual([])
    player.resume()
    await settle()
    audio.currentTime = 1
    player.pause()
    player.setVoice('three')
    await settle()
    expect(audio.paused).toBe(true)
    player.resume()
    await settle()
    expect(audio.currentTime).toBe(1)
    audio.finish()
    await settle()
    expect(log.voices).toEqual(['two', 'three'])
  })

  it('goes from a device voice to a natural one and back', async () => {
    const live = stubLive()
    const { player, log, audio } = setup(live)
    player.resume()
    await settle()
    player.setVoice('natural', stubEngine())
    await settle()
    expect(live.calls[0].signal.aborted).toBe(false)
    live.calls[0].end()
    await settle()
    expect(log.spoken).toEqual(['The cell divides fast.', 'It grows.'])
    player.setVoice('device', live)
    expect(audio.paused).toBe(false)
    audio.finish()
    await settle()
    expect(log.voices).toEqual(['one', 'natural', 'device'])
  })
})

describe('device voices', () => {
  it('speak a sentence at a time, with the speed of the moment', async () => {
    const live = stubLive()
    const { player, log } = setup(live, DOC, 1.2)
    player.playFrom({ s: 0, w: 2 })
    player.setRate(0.8)
    live.calls[0].end()
    await settle()
    expect(live.calls.map((c) => [c.text, c.rate])).toEqual([['divides fast.', 1.2], ['It grows.', 0.8]])
    expect(log.states).toEqual(['loading', 'playing'])
  })

  it('stop when paused and read the sentence again after', async () => {
    const live = stubLive()
    const { player, log } = setup(live)
    player.playFrom({ s: 0, w: 2 })
    player.pause()
    await settle()
    expect(live.calls[0].signal.aborted).toBe(true)
    expect(log.states.at(-1)).toBe('paused')
    expect(log.errors).toEqual([])
    player.resume()
    expect(live.calls[1].text).toBe('divides fast.')
  })

  it('skip by estimated time, always to the start of a sentence, and always in the right direction', async () => {
    const live = stubLive()
    const doc = docOf('a'.repeat(400) + '.', 'b'.repeat(99) + '.', 'c'.repeat(400) + '.')
    const { player, log } = setup(live, doc)
    player.resume()
    player.skip(10)
    expect(log.at.at(-1)).toBe('1:-1')
    player.skip(-10)
    expect(log.at.at(-1)).toBe('0:-1')
    player.playFrom({ s: 2, w: 0 })
    player.skip(10)
    expect(log.states.at(-1)).toBe('ended')
  })
})

describe('trouble', () => {
  it('stops at the sentence that failed, says so, and reads it on retry', async () => {
    const engine = stubEngine()
    const { player, log, audio } = setup(engine)
    engine.broken = 'the graphics device was lost'
    player.playFrom({ s: 1, w: 0 })
    await settle()
    expect(log.errors).toEqual(['the graphics device was lost'])
    expect(log.states.at(-1)).toBe('paused')
    expect(log.spoken).toEqual([])
    engine.broken = null
    engine.ready.mockClear()
    player.resume()
    expect(engine.ready).toHaveBeenCalledTimes(1) // a crashed engine starts again
    await settle()
    expect(log.spoken).toEqual(['It grows.'])
    expect(audio.paused).toBe(false)
  })

  it('wakes a crashed engine in a new player too, but never by itself between sentences', async () => {
    const engine = stubEngine()
    const { player, audio } = setup(engine)
    player.resume()
    expect(engine.ready).toHaveBeenCalledTimes(1)
    await settle()
    audio.finish()
    await settle()
    expect(engine.ready).toHaveBeenCalledTimes(1) // it might download the model again, unasked
  })

  it('tries again by itself for a sentence that failed ahead of time', async () => {
    const engine = stubEngine({ auto: false })
    const { player, log, audio } = setup(engine)
    player.resume()
    engine.calls[0].give()
    await settle()
    engine.calls[1].fail('hiccup')
    await settle()
    expect(log.errors).toEqual([])
    audio.finish()
    engine.calls.filter((c) => c.text === 'It grows.').at(-1)!.give()
    await settle()
    expect(log.spoken).toEqual(['The cell divides fast.', 'It grows.'])
  })

  it('stops when the browser gives up on a sound in the middle', async () => {
    const { player, log, audio } = setup()
    player.resume()
    await settle()
    audio.error = { code: 3 }
    audio.dispatchEvent(new Event('error'))
    expect([log.states.at(-1), log.errors]).toEqual(['paused', ['The sound could not be played']])
  })

  it('stops at the sentence a device voice fails on', async () => {
    const live = stubLive()
    const { player, log } = setup(live)
    player.playFrom({ s: 3, w: 0 })
    live.calls[0].fail(new Error('network'))
    await settle()
    expect([log.states.at(-1), log.errors, live.calls.length]).toEqual(['paused', ['network'], 1])
  })

  it('treats speech that something else replaced as a pause', async () => {
    const live = stubLive()
    const { player, log } = setup(live)
    player.resume()
    live.calls[0].fail(new DOMException('Stopped', 'AbortError'))
    await settle()
    expect([log.states.at(-1), log.errors]).toEqual(['paused', []])
  })
})

describe('the system controls', () => {
  it('show the title and drive the player', async () => {
    const { player, log, audio } = setup()
    expect((navigator.mediaSession.metadata as MediaMetadata).title).toBe('notes.pdf')
    expect([...handlers.keys()].sort()).toEqual(['nexttrack', 'pause', 'play', 'previoustrack', 'seekbackward', 'seekforward'])
    handlers.get('play')!()
    await settle()
    handlers.get('nexttrack')!()
    expect(log.at.at(-1)).toBe('1:-1')
    handlers.get('pause')!()
    expect(audio.paused).toBe(true)
    player.destroy()
    expect([...handlers.values()].every((h) => h === null)).toBe(true)
  })
})

describe('any call in any state', () => {
  const acts: [string, (p: Player) => void][] = [
    ['playFrom', (p) => p.playFrom({ s: 2, w: 1 })], ['pause', (p) => p.pause()], ['resume', (p) => p.resume()],
    ['skip +', (p) => p.skip(10)], ['skip -', (p) => p.skip(-10)], ['next', (p) => p.nextSentence()], ['prev', (p) => p.prevSentence()],
    ['setVoice', (p) => p.setVoice('two')], ['setRate', (p) => p.setRate(2)], ['destroy', (p) => p.destroy()],
  ]
  it('leaves at most one voice speaking, and none after destroy', async () => {
    for (const auto of [true, false]) for (const [a, first] of acts) for (const [b, second] of acts) {
      const engine = stubEngine({ auto })
      const { player, log, audio } = setup(engine)
      player.resume()
      first(player)
      if (auto) await settle()
      second(player)
      await settle()
      const state = log.states.at(-1)
      expect({ a, b, auto, silent: audio.paused || isSilence(blobs.get(audio.src)) }).toEqual({ a, b, auto, silent: state !== 'playing' })
      player.destroy()
      const spoken = log.spoken.length
      for (const c of engine.calls) c.give()
      player.resume()
      player.playFrom({ s: 0, w: 0 })
      player.skip(10)
      await settle()
      expect(audio.paused).toBe(true)
      expect(log.spoken).toHaveLength(spoken)
      expect(blobs.size).toBe(0)
    }
  })
})

describe('text that is added while reading', () => {
  const some = (...shown: number[]) => build(['Zero is here.', 'One is here.', 'Two goes', 'on here.', 'Four is here.'].map((t, i) => page(i, shown.includes(i) ? [t] : [])))

  it('goes on without a break, and reads the new sentences in their place', async () => {
    const { player, log, audio } = setup(undefined, some(1, 4))
    player.playFrom({ s: 0, w: -1 })
    await settle()
    const plays = audio.plays.length
    audio.currentTime = 0.4
    player.setDoc(some(0, 1, 2, 3, 4))
    await settle()
    expect([audio.plays.length, audio.currentTime, audio.paused]).toEqual([plays, 0.4, false])
    audio.finish()
    await settle()
    audio.finish()
    await settle()
    expect(log.spoken).toEqual(['One is here.', 'Two goes on here.', 'Four is here.'])
    expect(log.at).toEqual(['0:-1', '2:-1', '3:-1'])
    expect(log.errors).toEqual([])
  })

  it('reads a sentence again when it turns out to be longer', async () => {
    const { player, log } = setup(undefined, some(1, 2))
    player.playFrom({ s: 1, w: -1 })
    await settle()
    player.setDoc(some(1, 2, 3))
    await settle()
    expect(log.spoken).toEqual(['Two goes', 'Two goes on here.'])
    expect(log.errors).toEqual([])
  })

  it('keeps waiting for a sentence that is still being made', async () => {
    const engine = stubEngine({ auto: false })
    const { player, log } = setup(engine, some(1))
    player.playFrom({ s: 0, w: -1 })
    player.setDoc(some(0, 1))
    engine.calls[0].give()
    await settle()
    expect(log.spoken).toEqual(['One is here.'])
    expect(log.states).toEqual(['loading', 'playing'])
  })

  it('waits for a page that is still missing instead of skipping it', async () => {
    const { player, log, audio } = setup(undefined, { ...some(0, 4), pending: [1, 2, 3] })
    player.playFrom({ s: 0, w: -1 })
    await settle()
    audio.finish()
    await settle()
    expect(log.states).toEqual(['loading', 'playing', 'loading'])
    player.setDoc({ ...some(0, 2, 3, 4), pending: [1] })
    await settle()
    expect(log.spoken).toEqual(['Zero is here.'])
    player.setDoc(some(0, 1, 2, 3, 4))
    await settle()
    expect(log.spoken).toEqual(['Zero is here.', 'One is here.'])
  })

  it('can be paused while it waits for a page, and ends when that page is empty', async () => {
    const { player, log, audio } = setup(undefined, { ...some(0), pending: [1] })
    player.playFrom({ s: 0, w: -1 })
    await settle()
    audio.finish()
    await settle()
    player.pause()
    expect(log.states.at(-1)).toBe('paused')
    player.resume()
    await settle()
    audio.finish()
    await settle()
    player.setDoc(some(0))
    await settle()
    expect(log.states.at(-1)).toBe('ended')
  })

  it('starts no sound while paused, and leaves the voice of a device alone', async () => {
    const paused = setup(undefined, some(1))
    paused.player.setDoc(some(0, 1))
    await settle()
    expect(paused.log.spoken).toEqual([])
    const live = stubLive()
    const { player } = setup(live, some(1))
    player.playFrom({ s: 0, w: -1 })
    player.setDoc(some(0, 1, 4))
    expect(live.calls[0].signal.aborted).toBe(false)
    live.calls[0].end()
    await settle()
    expect(live.calls.map((c) => c.text)).toEqual(['One is here.', 'Four is here.'])
  })
})
