import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Exporter, type ExportRequest } from '../../src/export/Exporter'
import { exportVoice, fileNameFor, fileSize, makingTime, megabytes, modelPlace, timeText } from '../../src/export/facts'
import { guardPage, keepAwake, saveFile } from '../../src/export/page'
import { DEFAULT_SETTINGS, type ListeningState } from '../../src/player/listening'
import { exportProblem } from '../../src/player/problems'
import { ModelGoneError } from '../../src/tts/kokoroEngine'
import type { BufferEngine, Clip } from '../../src/tts/types'
import { docOf } from './helpers'

vi.mock('../../src/export/page', () => ({ guardPage: vi.fn(), keepAwake: vi.fn(), saveFile: vi.fn() }))

const aborted = () => new DOMException('Stopped', 'AbortError')
const doc = docOf('One.', 'Two.', 'Three.')

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:1')
  vi.spyOn(URL, 'revokeObjectURL').mockReturnValue()
  vi.spyOn(console, 'error').mockReturnValue()
})
afterEach(() => void vi.restoreAllMocks())

/** A voice that does each step only when told to. */
function handEngine() {
  let load = { resolve: () => {}, reject: (_: Error) => {} }
  const progress = new Set<(f: number) => void>()
  const asked: { text: string; voiceId: string; give(): void; fail(m: string): void }[] = []
  const engine = {
    kind: 'buffer' as const,
    voices: () => [],
    ready: vi.fn(() => new Promise<void>((resolve, reject) => (load = { resolve, reject }))),
    onProgress: (cb: (f: number) => void) => void progress.add(cb),
    synthesize: vi.fn((text: string, voiceId: string, _signal: AbortSignal) => new Promise<Clip>((resolve, reject) => {
      asked.push({ text, voiceId, give: () => resolve({ samples: new Float32Array(2400), sampleRate: 24000 }), fail: (m) => reject(new Error(m)) })
    })),
    dispose: vi.fn(() => load.reject(aborted())),
  }
  return { engine, asked, progress: (f: number) => progress.forEach((cb) => cb(f)), loaded: () => load.resolve(), failed: (m: string) => load.reject(new Error(m)) }
}

function setup({ supported = false, cached = false } = {}) {
  const own = handEngine()
  const shared = handEngine()
  const release = vi.fn()
  const createSmall = vi.fn(() => own.engine)
  const loan = { engine: shared.engine as BufferEngine, release, waited: 0 }
  const lend = vi.fn(() => loan)
  const live = { natural: 'available', progress: 0 } as ListeningState
  const now = { cached }
  const exporter = new Exporter({ lend, factor: null, state: live }, {
    naturalSupported: async () => supported, naturalCached: async () => now.cached, smallCached: async () => now.cached,
    cachedVoices: async () => ['af_heart'], createSmall,
  })
  const start = (change: Partial<ExportRequest> = {}) =>
    exporter.start({ doc, pdfName: 'notes.pdf', from: null, voiceId: 'af_heart', mode: supported ? 'webgpu' : 'wasm', model: cached ? 'here' : 'missing', ...change })
  return { live, now, loan, exporter, own, shared, release, createSmall, lend, start }
}
const asks = (t: { asked: unknown[] }, n: number) => vi.waitFor(() => expect(t.asked).toHaveLength(n))

describe('Exporter', () => {
  it('loads nothing until it is started, and knows what it would have to download', async () => {
    const t = setup()
    expect(await t.exporter.plan()).toEqual({ mode: 'wasm', cached: false, voices: ['af_heart'] })
    expect(await setup({ supported: true, cached: true }).exporter.plan()).toEqual({ mode: 'webgpu', cached: true, voices: ['af_heart'] })
    expect(t.createSmall).not.toHaveBeenCalled()
    expect(t.lend).not.toHaveBeenCalled()
  })

  it('downloads, makes and saves the file, then frees the voice', async () => {
    const t = setup()
    t.start()
    expect(t.exporter.state).toMatchObject({ step: 'loading', fileName: 'notes.mp3', model: 'missing', fraction: 0 })
    expect(guardPage).toHaveBeenCalledTimes(1)
    expect(keepAwake).toHaveBeenCalledTimes(1)
    const over = vi.mocked(guardPage).mock.calls[0][0]
    t.own.progress(0.4)
    expect(t.exporter.state.fraction).toBe(0.4)
    t.own.loaded()
    await asks(t.own, 1)
    expect(t.exporter.state).toMatchObject({ step: 'making', fraction: 0 })
    t.own.asked[0].give()
    await asks(t.own, 2)
    expect(t.exporter.state.fraction).toBeCloseTo(4 / 14)
    expect(over.aborted).toBe(false)
    t.own.asked[1].give()
    await asks(t.own, 3)
    t.own.asked[2].give()
    await vi.waitFor(() => expect(t.exporter.state.step).toBe('done'))
    expect(t.exporter.state.file).toMatchObject({ url: 'blob:1' })
    expect(saveFile).toHaveBeenCalledExactlyOnceWith('blob:1', 'notes.mp3')
    expect(over.aborted).toBe(true)
    expect(t.own.engine.dispose).toHaveBeenCalled()
  })

  it.each(['the download', 'a sentence'])('frees its own voice at once when cancelled during %s', async (when) => {
    const t = setup()
    t.start()
    if (when === 'a sentence') {
      t.own.loaded()
      await asks(t.own, 1)
    }
    t.exporter.cancel()
    expect(t.own.engine.dispose).toHaveBeenCalledTimes(1)
    expect(t.exporter.state.step).toBe('idle')
    t.own.asked[0]?.give()
    await new Promise((r) => setTimeout(r, 20))
    expect(t.own.asked.length).toBeLessThan(2)
    expect(t.exporter.state.step).toBe('idle')
    expect(saveFile).not.toHaveBeenCalled()
    expect(vi.mocked(guardPage).mock.calls[0][0].aborted).toBe(true)
  })

  it('borrows the voice that reads aloud where that works, and gives it back', async () => {
    const t = setup({ supported: true, cached: true })
    t.start()
    t.shared.loaded()
    await asks(t.shared, 1)
    expect(t.createSmall).not.toHaveBeenCalled()
    t.exporter.cancel()
    expect(t.shared.engine.synthesize.mock.calls[0][2].aborted).toBe(true)
    expect(t.release).toHaveBeenCalled()
    expect(t.shared.engine.dispose).not.toHaveBeenCalled()
  })

  it('says what went wrong, and does the same export again on request', async () => {
    const t = setup({ cached: true })
    t.start({ from: { s: 1, w: -1 } })
    t.own.failed('no backend')
    await vi.waitFor(() => expect(t.exporter.state.step).toBe('failed'))
    expect(t.exporter.state.problem).toContain("couldn't start")
    expect(t.own.engine.dispose).toHaveBeenCalled()
    await t.exporter.retry()
    expect(t.exporter.state).toMatchObject({ step: 'loading', fileName: 'notes.mp3', problem: null })
    t.own.loaded()
    await asks(t.own, 1)
    expect(t.own.asked[0].text).toBe('Two.')
  })

  it('asks again before a retry that has to download, for the same document and place', async () => {
    const t = setup({ supported: true })
    t.live.natural = 'downloading'
    t.live.progress = 0.3
    t.start({ from: { s: 1, w: -1 }, model: 'coming' })
    expect(t.exporter.state).toMatchObject({ step: 'loading', model: 'coming', fraction: 0.3 })
    t.live.natural = 'available' // cancelled in the player bar
    t.shared.engine.dispose()
    await vi.waitFor(() => expect(t.exporter.state.step).toBe('failed'))
    await t.exporter.retry()
    expect(t.exporter.state).toMatchObject({ step: 'idle', again: { pdfName: 'notes.pdf', from: { s: 1, w: -1 } } })
    expect(t.lend).toHaveBeenCalledTimes(1)
    t.exporter.start({ ...t.exporter.state.again!, model: 'missing' })
    expect(t.exporter.state).toMatchObject({ step: 'loading', again: null })
  })

  it('retries at once when the model has arrived meanwhile', async () => {
    const t = setup()
    t.start()
    t.own.failed('Failed to fetch')
    await vi.waitFor(() => expect(t.exporter.state.step).toBe('failed'))
    t.now.cached = true
    await t.exporter.retry()
    expect(t.exporter.state).toMatchObject({ step: 'loading', model: 'here' })
  })

  it('gives the file back to the browser some time after it was let go', async () => {
    const t = setup()
    t.start({ doc: docOf('One.') })
    t.own.loaded()
    await asks(t.own, 1)
    t.own.asked[0].give()
    await vi.waitFor(() => expect(t.exporter.state.step).toBe('done'))
    vi.useFakeTimers()
    try {
      t.exporter.reset()
      vi.advanceTimersByTime(10_000)
      expect(URL.revokeObjectURL).not.toHaveBeenCalled()
      vi.advanceTimersByTime(60_000)
      expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:1')
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not count waiting for the reader as the speed of the voice', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
    const t = setup({ supported: true, cached: true })
    t.start()
    t.shared.loaded()
    await asks(t.shared, 1)
    clock.mockReturnValue(8000)
    t.loan.waited = 6000
    t.shared.asked[0].give()
    await asks(t.shared, 2)
    expect(t.exporter.secsFor(100, 'webgpu')).toBeCloseTo(50) // 2 s of work for 4 characters
    expect(t.exporter.state.secsLeft).toBeCloseTo(20) // at the pace it really goes
  })

  it('fails when a sentence fails twice', async () => {
    const t = setup()
    t.start()
    t.own.loaded()
    await asks(t.own, 1)
    t.own.asked[0].fail('broken')
    await vi.waitFor(() => expect(t.own.engine.ready).toHaveBeenCalledTimes(2))
    t.own.loaded()
    await asks(t.own, 2)
    t.own.asked[1].fail('broken')
    await vi.waitFor(() => expect(t.exporter.state.step).toBe('failed'))
    expect(saveFile).not.toHaveBeenCalled()
  })

  it('makes one file at a time', () => {
    const t = setup()
    t.start()
    t.start({ pdfName: 'other.pdf' })
    expect(t.createSmall).toHaveBeenCalledTimes(1)
    expect(t.exporter.state.fileName).toBe('notes.mp3')
  })

  it('works out the time left from the sentences made last', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
    const t = setup()
    t.start()
    t.own.loaded()
    await asks(t.own, 1)
    expect(t.exporter.state.secsLeft).toBeCloseTo(14 * 0.065 * 3) // a guess
    clock.mockReturnValue(8000)
    t.own.asked[0].give()
    await asks(t.own, 2)
    expect(t.exporter.state.secsLeft).toBeCloseTo(20) // 2 s for each of 10 characters
    expect(t.exporter.secsFor(100, 'wasm')).toBeCloseTo(200) // and for the next file
  })
})

describe('what the dialog says', () => {
  it('names the file after the PDF', () => {
    expect(fileNameFor('notes.pdf')).toBe('notes.mp3')
    expect(fileNameFor('Week 1.2 Notes.PDF')).toBe('Week 1.2 Notes.mp3')
    expect(fileNameFor('a/b:c*"d"?.pdf')).toBe('a_b_c__d__.mp3')
    expect(fileNameFor('.pdf')).toBe('document.mp3')
    expect(fileNameFor('..hidden .pdf')).toBe('hidden.mp3')
  })

  it('knows whether the model is here, on its way or has to be asked for', () => {
    const at = (cached: boolean, natural: ListeningState['natural'], mode: 'webgpu' | 'wasm' = 'webgpu') => modelPlace({ mode, cached }, natural)
    expect([at(true, 'slow'), at(false, 'ready'), at(false, 'starting')]).toEqual(['here', 'here', 'here'])
    expect(at(false, 'downloading')).toBe('coming')
    expect([at(false, 'available'), at(false, 'failed'), at(false, 'unsupported', 'wasm')]).toEqual(['missing', 'missing', 'missing'])
  })

  it('rounds times and sizes', () => {
    expect([20, 61, 12.4 * 60, 47 * 60, 100 * 60, 120 * 60, 151 * 60].map(timeText)).toEqual(
      ['less than a minute', 'about 1 minute', 'about 12 minutes', 'about 45 minutes', 'about 1.5 hours', 'about 2 hours', 'about 2.5 hours'])
    expect(megabytes(60)).toBeCloseTo(0.48)
    expect([10, 600, 36000].map((secs) => fileSize(megabytes(secs)))).toEqual(['less than 1 MB', 'about 5 MB', 'about 290 MB'])
  })

  it('uses the chosen natural voice, and Heart in place of a device voice', () => {
    expect(exportVoice({ ...DEFAULT_SETTINGS, naturalId: 'bm_george' }).id).toBe('bm_george')
    expect(exportVoice({ ...DEFAULT_SETTINGS, naturalId: 'bm_george', prefer: 'device' }).id).toBe('af_heart')
  })

  it('is careful with a device that was not measured, and more with one that was slow', () => {
    expect(makingTime('webgpu', { factor: 0.1, slow: false })).toBe(0.1)
    expect(makingTime('webgpu', { factor: null, slow: false })).toBeLessThan(makingTime('webgpu', { factor: null, slow: true }))
    expect(makingTime('wasm', { factor: 0.1, slow: false })).toBeGreaterThan(1)
  })

  it('tells problems apart', () => {
    expect(exportProblem(new Error('Failed to fetch'), 'loading')).toContain('connection')
    expect(exportProblem(new RangeError('Array buffer allocation failed'), 'making')).toContain('memory')
    expect(exportProblem(new DOMException('Quota exceeded', 'QuotaExceededError'), 'loading')).toContain('storage')
    expect(exportProblem(aborted(), 'loading')).toContain('was stopped')
    expect(exportProblem(new Error('no backend'), 'loading')).toContain("couldn't start")
    expect(exportProblem(new TypeError('Failed to fetch dynamically imported module: /exportDoc-1.js'), 'loading')).toContain('reload the page')
    expect(exportProblem(new TypeError('Importing a module script failed.'), 'loading')).toContain('reload the page')
    for (const during of ['loading', 'making'] as const) expect(exportProblem(new ModelGoneError(), during)).toContain('downloaded again')
    expect(exportProblem(new Error('odd'), 'making')).toContain('sentence')
  })
})
