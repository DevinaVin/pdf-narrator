import { describe, expect, it, vi } from 'vitest'
import { Listening, type Settings } from '../../src/player/listening'
import { voiceProblem } from '../../src/player/problems'
import type { Voice } from '../../src/tts/types'
import { KOKORO_VOICES } from '../../src/tts/voices'

const device = (id: string, online = false): Voice => ({ id, label: id, engine: 'system', online })
const aborted = () => new DOMException('Stopped', 'AbortError')
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

function setup({ voices = [device('sam'), device('dan')], supported = true, cached = false, factor = 0.1 as number | number[] | Error, settings = {} as Partial<Settings> } = {}) {
  const listeners: ((f: number) => void)[] = []
  let load = { resolve: () => {}, reject: (_: Error) => {} }
  let changed = () => {}
  const natural = {
    kind: 'buffer' as const,
    voices: () => KOKORO_VOICES,
    ready: vi.fn(() => new Promise<void>((resolve, reject) => (load = { resolve, reject }))),
    onProgress: vi.fn((cb: (f: number) => void) => void listeners.push(cb)),
    synthesize: vi.fn(),
    dispose: vi.fn(() => load.reject(aborted())),
  }
  const system = {
    kind: 'live' as const,
    voices: () => voices,
    ready: async () => {},
    speak: vi.fn(),
    onVoicesChanged: (cb: () => void) => ((changed = cb), () => {}),
  }
  const speedFactor = vi.fn(async () => {
    if (factor instanceof Error) throw factor
    return Array.isArray(factor) ? factor.shift()! : factor
  })
  const listening = new Listening({
    system, natural,
    naturalSupported: async () => supported,
    naturalCached: async () => cached,
    speedFactor,
  }, settings)
  listening.start()
  return {
    listening, natural, system, speedFactor,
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
    expect(t.listening.engineOf('af_heart')).toBe(t.natural)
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

  it('reports a speed check that fails', async () => {
    const t = setup({ factor: new Error('Failed to fetch') })
    await settle()
    t.listening.download()
    await t.done()
    expect(t.now().natural).toBe('failed')
  })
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
