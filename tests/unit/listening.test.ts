import { describe, expect, it, vi } from 'vitest'
import { ModelGoneError } from '../../src/tts/kokoroEngine'
import { Listening, type Settings } from '../../src/player/listening'
import { voiceProblem } from '../../src/player/problems'
import type { Voice } from '../../src/tts/types'
import { ClipQueue } from '../../src/player/ClipQueue'
import { speakText } from '../../src/tts/speech'
import { KOKORO_VOICES, splitForVoice } from '../../src/tts/voices'
import { docOf } from './helpers'

const device = (id: string, online = false): Voice => ({ id, label: id, engine: 'system', online })
const aborted = () => new DOMException('Stopped', 'AbortError')
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

function setup({ voices = [device('sam'), device('dan')], supported = true, cached = false, factor = 0.1 as number | number[] | Error, files = KOKORO_VOICES.map((v) => v.id), settings = {} as Partial<Settings> } = {}) {
  const listeners: ((f: number) => void)[] = []
  let load = { resolve: () => {}, reject: (_: Error) => {} }
  let changed = () => {}
  const natural = {
    kind: 'buffer' as const,
    voices: () => KOKORO_VOICES,
    ready: vi.fn(() => new Promise<void>((resolve, reject) => (load = { resolve, reject }))),
    onProgress: vi.fn((cb: (f: number) => void) => void listeners.push(cb)),
    synthesize: vi.fn(async (_text: string, _voiceId: string, _signal: AbortSignal) => ({ samples: new Float32Array(1), sampleRate: 1 })),
    dispose: vi.fn(() => load.reject(aborted())),
  }
  const system = {
    kind: 'live' as const,
    voices: () => voices,
    ready: async () => {},
    speak: vi.fn(),
    onVoicesChanged: (cb: () => void) => ((changed = cb), () => {}),
  }
  const save = vi.fn()
  const speedFactor = vi.fn(async (_engine: unknown, _voiceId: string) => {
    if (factor instanceof Error) throw factor
    return Array.isArray(factor) ? factor.shift()! : factor
  })
  const listening = new Listening({
    system, natural,
    naturalSupported: async () => supported,
    naturalCached: async () => cached,
    cachedVoices: async () => files,
    speedFactor,
  }, settings, save)
  listening.start()
  return {
    listening, natural, system, speedFactor, save,
    setFactor: (f: typeof factor) => { factor = f },
    now: () => listening.state,
    progress: (f: number) => listeners.forEach((cb) => cb(f)),
    done: async () => { load.resolve(); await settle() },
    fail: async (m: string) => { load.reject(new Error(m)); await settle() },
    setVoices: (list: Voice[]) => { voices = list; changed() },
  }
}

describe('at the start', () => {
  it('reads with the best device voice and downloads nothing', async () => {
    const t = setup()
    await settle()
    expect(t.now()).toMatchObject({ voiceId: 'sam', rate: 1, natural: 'available', naturalVoices: [], searching: false })
    expect(t.listening.engineOf('sam')).toBe(t.system)
    expect(t.natural.ready).not.toHaveBeenCalled()
  })

  it('never picks an online voice by itself, since it sends the text away', async () => {
    const t = setup({ voices: [device('aria', true), device('sam')] })
    await settle()
    expect(t.now().voiceId).toBe('sam')
    t.setVoices([device('aria', true)])
    expect(t.now().voiceId).toBeNull()
    t.listening.choose('aria')
    expect(t.now().voiceId).toBe('aria')
  })

  it('loads a model that is already there without asking, and switches to it', async () => {
    const t = setup({ cached: true })
    await settle()
    expect(t.now()).toMatchObject({ natural: 'starting', voiceId: 'sam' })
    await t.done()
    expect(t.now()).toMatchObject({ natural: 'ready', voiceId: 'af_heart' })
    expect(t.listening.engineOf('af_heart').kind).toBe('buffer')
  })

  it('offers nothing where natural voices cannot run', async () => {
    const t = setup({ supported: false, cached: true, voices: [] })
    await settle()
    expect(t.now()).toMatchObject({ natural: 'unsupported', voiceId: null })
  })

  it('takes voices that arrive late, and copes with a chosen one that disappears', async () => {
    const t = setup({ voices: [] })
    await settle()
    expect(t.now().voiceId).toBeNull()
    t.setVoices([device('sam'), device('dan')])
    expect(t.now().voiceId).toBe('sam')
    t.listening.choose('dan')
    t.setVoices([device('sam')])
    expect(t.now().voiceId).toBe('sam')
  })

  it('starts from saved settings, and gives them back', async () => {
    const t = setup({ cached: true, settings: { prefer: 'natural', naturalId: 'bm_george', deviceId: 'dan', rate: 1.4 } })
    await settle()
    expect(t.now()).toMatchObject({ voiceId: 'dan', rate: 1.4 })
    await t.done()
    expect(t.now().voiceId).toBe('bm_george')
    expect(t.listening.settings).toEqual({ prefer: 'natural', naturalId: 'bm_george', deviceId: 'dan', rate: 1.4, slow: false })
  })
})

describe('an online voice', () => {
  const aria = device('aria', true)

  it('is not used on a later visit after going back to a natural one', async () => {
    const t = setup({ voices: [aria], cached: true, factor: 0.9 })
    await settle()
    await t.done()
    expect(t.now()).toMatchObject({ natural: 'ready', slow: true })
    t.listening.choose('aria')
    expect(t.now().voiceId).toBe('aria')
    t.listening.choose('bm_george')
    const { settings } = t.listening
    expect(settings).toMatchObject({ prefer: 'natural', deviceId: 'aria', slow: true })

    const next = setup({ voices: [aria], cached: true, factor: 0.9, settings })
    await settle()
    expect(next.now().voiceId).toBeNull()
    await next.done()
    expect(next.now()).toMatchObject({ natural: 'ready', voiceId: 'bm_george' })

    const gone = setup({ voices: [aria], cached: false, settings })
    await settle()
    expect(gone.now()).toMatchObject({ natural: 'available', voiceId: null })
    expect(gone.natural.ready).not.toHaveBeenCalled()
  })

  it('is used again on a later visit when it was the last choice', async () => {
    const t = setup({ voices: [aria, device('sam')], settings: { prefer: 'device', deviceId: 'aria' } })
    await settle()
    expect(t.now().voiceId).toBe('aria')
    t.listening.download() // which chooses the natural ones
    expect(t.now().voiceId).toBe('sam')
  })
})

it('keeps a saved device voice that is not there today', async () => {
  const t = setup({ settings: { prefer: 'device', deviceId: 'gone' } })
  await settle()
  expect(t.now()).toMatchObject({ voiceId: 'sam', problem: null })
  expect(t.listening.settings).toMatchObject({ prefer: 'device', deviceId: 'gone' })
})

describe('getting natural voices', () => {
  it('shows progress and then uses them', async () => {
    const t = setup()
    await settle()
    t.listening.download()
    expect(t.now()).toMatchObject({ natural: 'downloading', progress: 0, voiceId: 'sam' })
    t.progress(0.5)
    expect(t.now().progress).toBe(0.5)
    t.progress(1)
    expect(t.now().natural).toBe('starting')
    await t.done()
    expect(t.now()).toMatchObject({ natural: 'ready', voiceId: 'af_heart' })
  })

  it('leaves a device voice alone that was picked meanwhile', async () => {
    const t = setup()
    await settle()
    t.listening.download()
    t.listening.choose('dan')
    await t.done()
    expect(t.now()).toMatchObject({ natural: 'ready', voiceId: 'dan' })
  })

  it('counts pressing the button as choosing them, but keeps the device voice until then', async () => {
    const t = setup()
    await settle()
    t.listening.choose('dan')
    t.listening.download()
    expect(t.now().voiceId).toBe('dan')
    await t.done()
    expect(t.now().voiceId).toBe('af_heart')
  })

  it('can be cancelled and started again, listening for progress only once', async () => {
    const t = setup()
    await settle()
    t.listening.download()
    t.progress(0.4)
    t.listening.cancelDownload()
    await settle()
    expect(t.now()).toMatchObject({ natural: 'available', problem: null })
    t.progress(0.5) // too late to matter
    expect(t.now().natural).toBe('available')
    t.listening.download()
    expect(t.now()).toMatchObject({ natural: 'downloading', progress: 0 })
    await t.done()
    expect(t.now().natural).toBe('ready')
    expect(t.natural.onProgress).toHaveBeenCalledTimes(1)
  })

  it('says what went wrong and can be tried again', async () => {
    const t = setup()
    await settle()
    t.listening.download()
    await t.fail('The natural voice could not be loaded: Failed to fetch')
    expect(t.now()).toMatchObject({ natural: 'failed', voiceId: 'sam', problem: expect.stringContaining('connection') })
    t.listening.download()
    expect(t.now()).toMatchObject({ natural: 'downloading', problem: null })
    await t.fail('The natural voice could not be loaded: no adapter')
    expect(t.now().problem).not.toContain('connection')
  })

  it('keeps the device voice where natural ones are slow, and frees their memory', async () => {
    const t = setup({ factor: 0.9 })
    await settle()
    t.listening.download()
    await t.done()
    expect(t.now()).toMatchObject({ natural: 'slow', voiceId: 'sam', naturalVoices: [] })
    expect(t.listening.settings.slow).toBe(true)
    expect(t.natural.dispose).toHaveBeenCalled()
  })

  it('measures up to three times before it calls them slow', async () => {
    const t = setup({ factor: [0.9, 0.8, 0.3] })
    await settle()
    t.listening.download()
    await t.done()
    expect(t.now()).toMatchObject({ natural: 'ready', slow: false, voiceId: 'af_heart' })
    expect(t.speedFactor).toHaveBeenCalledTimes(3)

    const quick = setup()
    await settle()
    quick.listening.download()
    await quick.done()
    expect(quick.speedFactor).toHaveBeenCalledTimes(1)
  })

  it('can try slow ones again', async () => {
    const t = setup({ cached: true, factor: [0.9, 0.9, 0.9, 0.2] })
    await settle()
    await t.done()
    expect(t.now()).toMatchObject({ natural: 'slow', slow: true, voiceId: 'sam' })
    t.listening.retryNatural()
    await settle()
    expect(t.now().natural).toBe('starting')
    await t.done()
    expect(t.now()).toMatchObject({ natural: 'ready', slow: false, voiceId: 'af_heart' })
    expect(t.listening.settings.slow).toBe(false)

    const gone = setup({ factor: 0.9 })
    await settle()
    gone.listening.download()
    await gone.done()
    await gone.listening.retryNatural()
    expect(gone.now().natural).toBe('available')
    expect(gone.natural.ready).toHaveBeenCalledTimes(1)
  })

  it('remembers that they are slow instead of loading them to find out again', async () => {
    const t = setup({ cached: true, settings: { slow: true } })
    await settle()
    expect(t.now()).toMatchObject({ natural: 'slow', slow: true, voiceId: 'sam' })
    expect(t.natural.ready).not.toHaveBeenCalled()
    const gone = setup({ cached: false, settings: { slow: true } })
    await settle()
    expect(gone.now().natural).toBe('available') // the button names the size of the download
    const alone = setup({ cached: true, settings: { slow: true }, voices: [] })
    await settle()
    expect(alone.natural.ready).toHaveBeenCalled()
  })

  it('still uses slow ones when there is nothing else, and says that they are', async () => {
    const t = setup({ factor: 0.9, voices: [] })
    await settle()
    t.listening.download()
    await t.done()
    expect(t.now()).toMatchObject({ natural: 'ready', slow: true, voiceId: 'af_heart' })
    const online = setup({ factor: 0.9, cached: true, voices: [device('aria', true)] }) // which needs the reader's word
    await settle()
    await online.done()
    expect(online.now()).toMatchObject({ natural: 'ready', slow: true, voiceId: 'af_heart' })
  })

  it('reports a speed check that fails, unless only the file of the voice was missing', async () => {
    const t = setup({ factor: new Error('the graphics device was lost') })
    await settle()
    t.listening.download()
    await t.done()
    expect(t.now().natural).toBe('failed')

    const offline = setup({ factor: new Error('Failed to fetch') })
    await settle()
    offline.listening.download()
    await offline.done()
    expect(offline.now()).toMatchObject({ natural: 'ready', slow: false, problem: null })
  })
})

describe('the files of single voices', () => {
  const { signal } = new AbortController()
  const speak = (t: ReturnType<typeof setup>, id = 'af_heart') => (t.listening.engineOf(id) as typeof t.natural).synthesize('Hi.', id, signal)

  it('measures with the chosen voice at the start, or with another one that is there', async () => {
    const t = setup({ cached: true, settings: { naturalId: 'bm_george' } })
    await settle()
    await t.done()
    expect(t.speedFactor.mock.calls.map((c) => c[1])).toEqual(['bm_george'])
    const other = setup({ cached: true, files: ['bf_emma'], settings: { naturalId: 'bm_george' } })
    await settle()
    await other.done()
    expect(other.speedFactor.mock.calls.map((c) => c[1])).toEqual(['bf_emma'])
    expect(other.now()).toMatchObject({ natural: 'ready', voiceId: 'bm_george' })
  })

  it('without any, offers the voices and measures once, when the first is played', async () => {
    const t = setup({ cached: true, files: [] })
    await settle()
    await t.done()
    expect(t.now()).toMatchObject({ natural: 'ready', voiceId: 'af_heart' })
    expect(t.speedFactor).not.toHaveBeenCalled()
    await Promise.all([speak(t, 'bf_emma'), speak(t, 'bf_emma')])
    await speak(t)
    expect(t.speedFactor.mock.calls.map((c) => c[1])).toEqual(['bf_emma'])
    expect(t.natural.synthesize).toHaveBeenCalledTimes(3)
    expect(t.save).toHaveBeenLastCalledWith({ slow: false })
  })

  it('goes to the device voice when they turn out slow then, once the clip in progress is done', async () => {
    const t = setup({ cached: true, files: [], factor: 0.9 })
    await settle()
    await t.done()
    let finish = () => {}
    t.natural.synthesize.mockImplementation(() => new Promise((resolve) => (finish = () => resolve({ samples: new Float32Array(1), sampleRate: 1 }))))
    const clip = speak(t)
    await settle()
    expect(t.now()).toMatchObject({ natural: 'slow', slow: true, voiceId: 'sam' })
    expect(t.natural.dispose).not.toHaveBeenCalled()
    finish()
    await clip
    expect(t.natural.dispose).toHaveBeenCalledTimes(1)
    expect(t.save.mock.calls).toEqual([[{ slow: true }]])
  })

  it('a missing file fails that clip only, and the next one is measured', async () => {
    const t = setup({ cached: true, files: [], factor: new Error('Failed to fetch') })
    await settle()
    await t.done()
    t.natural.synthesize.mockRejectedValueOnce(new Error('Failed to fetch'))
    await expect(speak(t)).rejects.toThrow('Failed to fetch')
    expect(t.now()).toMatchObject({ natural: 'ready', slow: false, voiceId: 'af_heart' })
    t.setFactor(0.2)
    await speak(t, 'bf_emma')
    expect(t.speedFactor.mock.calls.map((c) => c[1])).toEqual(['af_heart', 'bf_emma'])
    expect(t.now().natural).toBe('ready')
  })

  it('stops waiting for the measurement at once when a clip is not wanted any more', async () => {
    const t = setup({ cached: true, files: [] })
    await settle()
    await t.done()
    t.speedFactor.mockReturnValue(new Promise(() => {}))
    const stop = new AbortController()
    const clip = (t.listening.engineOf('af_heart') as typeof t.natural).synthesize('Hi.', 'af_heart', stop.signal)
    stop.abort()
    await expect(clip).rejects.toMatchObject({ name: 'AbortError' })
    expect(t.natural.synthesize).not.toHaveBeenCalled()
  })
})

it('leaves no abort listeners behind', async () => {
  const t = setup({ cached: true, files: [] })
  await settle()
  await t.done()
  const { signal } = new AbortController()
  const added = vi.spyOn(signal, 'addEventListener')
  const removed = vi.spyOn(signal, 'removeEventListener')
  await (t.listening.engineOf('af_heart') as typeof t.natural).synthesize('Hi.', 'af_heart', signal)
  expect(added).toHaveBeenCalledTimes(1)
  expect(removed).toHaveBeenCalledWith('abort', added.mock.calls[0][1])
})

it('saves what the reader chose, the voice as a whole, and never a fallback', async () => {
  const t = setup({ settings: { prefer: 'device', deviceId: 'gone' } })
  await settle()
  t.setVoices([device('dan')])
  expect(t.now().voiceId).toBe('dan')
  expect(t.save).not.toHaveBeenCalled()
  t.listening.setRate(1.3)
  t.listening.choose('dan')
  t.listening.choose('bm_george')
  t.listening.download() // says it again, since another tab may have saved something else
  expect(t.save.mock.calls.map((c) => c[0])).toEqual([
    { rate: 1.3 },
    { prefer: 'device', naturalId: 'af_heart', deviceId: 'dan' },
    { prefer: 'natural', naturalId: 'bm_george', deviceId: 'dan' },
    { prefer: 'natural', naturalId: 'bm_george', deviceId: 'dan' },
  ])
})

it('tells subscribers about each change, with a new state object', async () => {
  const t = setup()
  await settle()
  const seen = vi.fn()
  const stop = t.listening.subscribe(seen)
  const before = t.now()
  t.listening.setRate(1.3)
  expect(seen).toHaveBeenCalledTimes(1)
  expect(t.now()).not.toBe(before)
  expect(t.now().rate).toBe(1.3)
  stop()
  t.listening.setRate(1)
  expect(seen).toHaveBeenCalledTimes(1)
})

describe('voiceProblem', () => {
  it('names the connection only when that is the cause', () => {
    for (const m of ['could not read this text: Failed to fetch', 'the voice could not be downloaded (503)', "The device's voice failed: network", 'Load failed']) {
      expect(voiceProblem(new Error(m), false)).toMatch(/^You're offline/)
      expect(voiceProblem(new Error(m), true)).toMatch(/connection/)
    }
    expect(voiceProblem(new Error('the graphics device was lost'), false)).toBe('The voice stopped working, so reading is paused at this sentence.')
  })
})

describe('lending the natural voice to an export', () => {
  const { signal } = new AbortController()
  const task = () => new Promise((r) => setTimeout(r))

  it('lets reading go first', async () => {
    const t = setup({ cached: true })
    await settle()
    await t.done()
    const loan = t.listening.lend()
    let finish = () => {}
    const clip = { samples: new Float32Array(1), sampleRate: 1 }
    t.natural.synthesize.mockImplementation((text) => (text === 'live' ? new Promise((r) => (finish = () => r(clip))) : Promise.resolve(clip)))
    const live = t.listening.engineOf('af_heart') as typeof t.natural
    const texts = () => t.natural.synthesize.mock.calls.map(([text]) => text)
    const first = live.synthesize('live', 'af_heart', signal)
    const exported = loan.engine.synthesize('export', 'af_heart', signal)
    await task()
    expect(texts()).toEqual(['live'])
    // The next sentence to read is asked for as soon as the one before it is there.
    const second = first.then(() => live.synthesize('live', 'af_heart', signal))
    finish()
    await task()
    expect(texts()).toEqual(['live', 'live'])
    finish()
    await second
    await exported
    expect(texts()).toEqual(['live', 'live', 'export'])
  })

  const LONG = 'A long sentence goes on and on, with one clause after another, '.repeat(16).trim() + '.'
  const PIECES = splitForVoice(LONG)

  /** Makes one clip at a time, in order, like the real worker. */
  async function oneAtATime(ms: number) {
    const t = setup({ cached: true })
    await settle()
    await t.done()
    const made: string[] = []
    let free = Promise.resolve()
    t.natural.synthesize.mockImplementation((text) => {
      const clip = free.then(() => new Promise<void>((r) => setTimeout(r, ms))).then(() => {
        made.push(text)
        return { samples: new Float32Array(240).fill(0.1), sampleRate: 24000 }
      })
      free = clip.then(() => {})
      return clip
    })
    return { ...t, made, live: t.listening.engineOf('af_heart') as typeof t.natural }
  }

  it('lets reading in between the pieces of a long sentence', async () => {
    expect(PIECES.length).toBeGreaterThan(2)
    const t = await oneAtATime(5)
    const exported = t.listening.lend().engine.synthesize(LONG, 'af_heart', signal)
    await task()
    await t.live.synthesize('live', 'af_heart', signal)
    expect(t.made).toEqual([PIECES[0], 'live'])
    await exported
    expect(t.made).toEqual([PIECES[0], 'live', ...PIECES.slice(1)])
  })

  it('waits before each piece, not only before the first', async () => {
    const t = await oneAtATime(5)
    const exported = t.listening.lend().engine.synthesize(LONG, 'af_heart', signal)
    await task()
    const next = t.live.synthesize('live 1', 'af_heart', signal).then(() => t.live.synthesize('live 2', 'af_heart', signal))
    await Promise.all([next, exported])
    expect(t.made).toEqual([PIECES[0], 'live 1', 'live 2', ...PIECES.slice(1)])
  })

  it('offers the download again when the model was lost, instead of fetching it', async () => {
    const t = setup({ cached: true, voices: [] })
    await settle()
    await t.done()
    expect(t.now()).toMatchObject({ natural: 'ready', voiceId: 'af_heart' })
    t.natural.ready.mockRejectedValue(new ModelGoneError())
    await expect((t.listening.engineOf('af_heart') as typeof t.natural).ready()).rejects.toThrow(ModelGoneError)
    expect(t.now()).toMatchObject({ natural: 'available', voiceId: null, naturalVoices: [] })
    t.natural.ready.mockClear()
    t.listening.download()
    expect(t.natural.ready).toHaveBeenCalledWith(true)
  })

  it('finishes while somebody goes on listening', async () => {
    const t = await oneAtATime(2)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:')
    vi.spyOn(URL, 'revokeObjectURL').mockReturnValue()
    const clips = new ClipQueue(docOf(...Array.from({ length: 500 }, (_, i) => `Live ${i}.`)))
    clips.setVoice({ engine: t.live, id: 'af_heart' })
    const loan = t.listening.lend()
    let exported = false
    void loan.engine.synthesize(LONG, 'af_heart', signal).then(() => (exported = true))
    let s = 0
    for (; !exported && s < 400; s++) {
      const clip = clips.now({ s, w: -1 })
      clips.ahead([s + 1, s + 2, s + 3], () => true)
      await clip.done
      await new Promise((r) => setTimeout(r, 8)) // the sentence sounds
    }
    clips.clear()
    expect(exported).toBe(true)
    expect(s).toBeGreaterThan(1)
    expect(t.made.filter((text) => !text.startsWith('Live'))).toEqual(PIECES)
    expect(loan.waited).toBeGreaterThan(0)
    vi.restoreAllMocks()
  })

  it('sounds the same in an export as when it is read', async () => {
    // Silence around each piece, and one piece with nothing to pronounce.
    const generate = async (piece: string) => {
      if (piece === PIECES[1]) return null
      const sound = new Float32Array(12000 + piece.length)
      return sound.fill(0.1 + PIECES.indexOf(piece) / 10, 5000, 7000 + piece.length)
    }
    const t = setup({ cached: true })
    await settle()
    await t.done()
    t.natural.synthesize.mockImplementation(async (text) => ({
      samples: new Float32Array(await speakText(text, generate, () => false)), sampleRate: 24000, silent: text === PIECES[1],
    }))
    const { samples } = await t.listening.lend().engine.synthesize(LONG, 'af_heart', signal)
    expect(samples).toEqual(await speakText(LONG, generate, () => false))
  })

  it('waits for a speed check, which it would spoil', async () => {
    const t = setup({ cached: true })
    let measured = (_: number) => {}
    t.speedFactor.mockReturnValueOnce(new Promise((r) => (measured = r)))
    await settle()
    await t.done()
    expect(t.speedFactor).toHaveBeenCalled()
    const exported = t.listening.lend().engine.synthesize('export', 'af_heart', signal)
    await task()
    expect(t.natural.synthesize).not.toHaveBeenCalled()
    measured(0.1)
    await exported
  })

  it('keeps the engine when reading turns out to be too slow during an export', async () => {
    const t = setup({ cached: true, files: [], factor: 2 })
    await settle()
    await t.done() // not measured yet: that needs the file of a voice
    const loan = t.listening.lend()
    await (t.listening.engineOf('af_heart') as typeof t.natural).synthesize('live', 'af_heart', signal)
    expect(t.now().natural).toBe('slow')
    expect(t.natural.dispose).not.toHaveBeenCalled()
    loan.release()
    expect(t.natural.dispose).toHaveBeenCalledTimes(1)
  })

  it('stops waiting when the export is cancelled', async () => {
    const t = setup({ cached: true })
    await settle()
    await t.done()
    t.natural.synthesize.mockReturnValue(new Promise(() => {}))
    void (t.listening.engineOf('af_heart') as typeof t.natural).synthesize('live', 'af_heart', signal)
    const stop = new AbortController()
    const exported = t.listening.lend().engine.synthesize('export', 'af_heart', stop.signal)
    stop.abort()
    await expect(exported).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('keeps voices that are too slow for reading until the export is done', async () => {
    const t = setup({ cached: true, settings: { slow: true } })
    await settle()
    expect(t.now().natural).toBe('slow')
    const loan = t.listening.lend()
    const ready = loan.engine.ready()
    await t.done()
    await ready
    expect(t.now().natural).toBe('slow')
    expect(t.natural.dispose).not.toHaveBeenCalled()
    loan.release()
    loan.release()
    expect(t.natural.dispose).toHaveBeenCalledTimes(1)
  })

  it('offers voices that an export downloaded for reading too, and keeps them', async () => {
    const t = setup({ settings: { prefer: 'device' } })
    await settle()
    const loan = t.listening.lend()
    const seen = vi.fn()
    loan.engine.onProgress(seen)
    const ready = loan.engine.ready()
    t.progress(0.5)
    expect(seen).toHaveBeenCalledWith(0.5)
    await t.done()
    await ready
    await t.done()
    expect(t.now()).toMatchObject({ natural: 'ready', voiceId: 'sam' })
    expect(t.listening.factor).toBe(0.1)
    loan.release()
    t.progress(0.6)
    expect(seen).toHaveBeenCalledTimes(1)
    expect(t.natural.dispose).not.toHaveBeenCalled()
  })

  it('stops a download that only the export wanted', async () => {
    const t = setup()
    await settle()
    const loan = t.listening.lend()
    const ready = loan.engine.ready()
    loan.release()
    await expect(ready).rejects.toMatchObject({ name: 'AbortError' })
    expect(t.now().natural).toBe('available')

    t.natural.dispose.mockClear()
    const other = t.listening.lend()
    other.engine.ready().catch(() => {})
    t.listening.download()
    other.release()
    expect(t.natural.dispose).not.toHaveBeenCalled() // the reader wants it as well now
  })
})
