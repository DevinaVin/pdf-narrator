import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cachedVoices, createKokoroEngine, isPhoneOrTablet, ModelGoneError, modelCached, naturalLiveSupported } from '../../src/tts/kokoroEngine'

class FakeWorker {
  static all: FakeWorker[] = []
  sent: { type: string; text?: string }[] = []
  terminated = false
  onmessage?: (e: { data: unknown }) => void
  onerror?: (e: unknown) => void
  constructor() { FakeWorker.all.push(this) }
  postMessage(m: { type: string }) { this.sent.push(m) }
  terminate() { this.terminated = true }
  emit(data: unknown) { this.onmessage?.({ data }) }
  clip(value: number) { this.emit({ type: 'clip', samples: new Float32Array([value]), sampleRate: 24000 }) }
  get texts() { return this.sent.filter((m) => m.type === 'speak').map((m) => m.text) }
}
const worker = () => FakeWorker.all.at(-1)!
const workers = (n: number) => vi.waitFor(() => expect(FakeWorker.all).toHaveLength(n))
const modelIsHere = () => vi.stubGlobal('caches', { has: async () => true, open: async () => ({ match: async () => new Response('x') }) })
const { signal } = new AbortController()
const aborted = expect.objectContaining({ name: 'AbortError' })

beforeEach(() => {
  FakeWorker.all = []
  vi.stubGlobal('Worker', FakeWorker)
})
afterEach(() => vi.unstubAllGlobals())

async function started() {
  const engine = createKokoroEngine('webgpu')
  const ready = engine.ready()
  worker().emit({ type: 'ready', voiceIds: ['af_heart', 'bm_george', 'zf_other'] })
  await ready
  return engine
}

describe('loading', () => {
  it('loads nothing until asked, then once', async () => {
    const engine = createKokoroEngine('wasm')
    expect(FakeWorker.all).toHaveLength(0)
    await expect(engine.synthesize('Hi.', 'af_heart', signal)).rejects.toThrow('not been loaded')
    void engine.ready()
    void engine.ready()
    expect(FakeWorker.all).toHaveLength(1)
    expect(worker().sent).toEqual([{ type: 'load', mode: 'wasm' }])
  })

  it('rejects, and can be tried again, when the browser refuses to start the worker', async () => {
    vi.stubGlobal('Worker', class { constructor() { throw new Error('blocked') } })
    const engine = createKokoroEngine('webgpu')
    const ready = engine.ready()
    await expect(ready).rejects.toThrow('The natural voice could not be loaded: blocked')
    vi.stubGlobal('Worker', FakeWorker)
    const again = engine.ready()
    worker().emit({ type: 'ready', voiceIds: [] })
    await again
  })

  it('lists only the voices the model has', async () => {
    expect((await started()).voices().map((v) => v.id)).toEqual(['af_heart', 'bm_george'])
  })

  it('reports one fraction, weighted by size, that never goes back', async () => {
    const engine = createKokoroEngine('wasm')
    const seen: number[] = []
    engine.onProgress((f) => seen.push(f))
    const ready = engine.ready()
    const progress = (file: string, loaded: number, total: number) => worker().emit({ type: 'progress', file, loaded, total })
    progress('config.json', 44, 44)
    expect(seen.at(-1) ?? 0).toBeLessThan(0.01)
    progress('onnx/model_quantized.onnx', 46e6, 92e6)
    expect(seen.at(-1)).toBeCloseTo(0.5, 2)
    progress('tokenizer.json', 10, 5e6) // a new file makes the total larger
    progress('onnx/model_quantized.onnx', 92e6, 92e6)
    progress('tokenizer.json', 5e6, 5e6)
    worker().emit({ type: 'ready', voiceIds: [] })
    await ready
    expect(seen).toEqual([...seen].sort((a, b) => a - b))
    expect(seen.at(-1)).toBe(1)
  })

  it('rejects clearly when the download fails, and a later call retries', async () => {
    const engine = createKokoroEngine('webgpu')
    const ready = engine.ready()
    const waiting = engine.synthesize('Hi.', 'af_heart', signal)
    worker().emit({ type: 'failed', message: 'Failed to fetch' })
    await expect(ready).rejects.toThrow('The natural voice could not be loaded: Failed to fetch')
    await expect(waiting).rejects.toThrow('could not be loaded')
    expect(worker().terminated).toBe(true)
    const again = engine.ready()
    expect(FakeWorker.all).toHaveLength(2)
    worker().emit({ type: 'ready', voiceIds: [] })
    await again
  })
})

describe('synthesize', () => {
  it('serves calls one at a time, in order', async () => {
    const engine = await started()
    const done: number[] = []
    const all = ['one', 'two'].map((t) => engine.synthesize(t, 'af_heart', signal).then((c) => done.push(c.samples[0])))
    expect(worker().texts).toEqual(['one'])
    worker().clip(1)
    expect(worker().texts).toEqual(['one', 'two'])
    worker().clip(2)
    await Promise.all(all)
    expect(done).toEqual([1, 2])
  })

  it('waits for a load in progress', async () => {
    const engine = createKokoroEngine('webgpu')
    void engine.ready()
    const clip = engine.synthesize('one', 'af_heart', signal)
    expect(worker().texts).toEqual([])
    worker().emit({ type: 'ready', voiceIds: ['af_heart'] })
    worker().clip(1)
    expect((await clip).sampleRate).toBe(24000)
  })

  it('drops an aborted call from the queue', async () => {
    const engine = await started()
    const stop = new AbortController()
    const [a, b, c] = [engine.synthesize('a', 'af_heart', signal), engine.synthesize('b', 'af_heart', stop.signal), engine.synthesize('c', 'af_heart', signal)]
    stop.abort()
    await expect(b).rejects.toEqual(aborted)
    worker().clip(1)
    worker().clip(3)
    expect((await a).samples[0]).toBe(1)
    expect((await c).samples[0]).toBe(3)
    expect(worker().texts).toEqual(['a', 'c'])
  })

  it('rejects an aborted running call at once and discards its result', async () => {
    const engine = await started()
    const stop = new AbortController()
    const a = engine.synthesize('a', 'af_heart', stop.signal)
    const b = engine.synthesize('b', 'af_heart', signal)
    stop.abort()
    await expect(a).rejects.toEqual(aborted)
    expect(worker().sent.at(-1)).toEqual({ type: 'cancel' })
    worker().clip(1) // a's late result
    worker().clip(2)
    expect((await b).samples[0]).toBe(2)
  })

  it('rejects a call that was aborted before it was made', async () => {
    const engine = await started()
    await expect(engine.synthesize('a', 'af_heart', AbortSignal.abort('why'))).rejects.toEqual(aborted)
    expect(worker().texts).toEqual([])
  })

  it('carries on after a failed call', async () => {
    const engine = await started()
    const a = engine.synthesize('a', 'af_heart', signal)
    const b = engine.synthesize('b', 'af_heart', signal)
    worker().emit({ type: 'error', message: 'The voice produced broken sound' })
    await expect(a).rejects.toThrow('broken sound')
    worker().clip(2)
    expect((await b).samples[0]).toBe(2)
  })

  it.each([
    ['a lost graphics device', () => worker().emit({ type: 'crashed', message: 'The graphics device was lost' })],
    ['a crashed worker', () => worker().onerror!({ message: 'boom', preventDefault() {} })],
  ])('rejects everything after %s and works again after ready()', async (_, crash) => {
    modelIsHere()
    const engine = await started()
    const calls = ['a', 'b'].map((t) => engine.synthesize(t, 'af_heart', signal))
    crash()
    for (const call of calls) await expect(call).rejects.toThrow('The natural voice stopped')
    expect(worker().terminated).toBe(true)
    await expect(engine.synthesize('c', 'af_heart', signal)).rejects.toThrow('not been loaded')
    const ready = engine.ready()
    expect(engine.ready()).toBe(ready)
    await workers(2)
    worker().emit({ type: 'ready', voiceIds: ['af_heart'] })
    await ready
    const clip = engine.synthesize('d', 'af_heart', signal)
    worker().clip(4)
    expect((await clip).samples[0]).toBe(4)
  })

  it('does not download the model again after a crash, unless the reader agreed to it', async () => {
    const engine = await started()
    worker().emit({ type: 'crashed', message: 'The graphics device was lost' })
    await expect(engine.ready()).rejects.toThrow(ModelGoneError)
    await expect(engine.ready()).rejects.toThrow(ModelGoneError) // somebody else may ask as well
    expect(FakeWorker.all).toHaveLength(1)
    void engine.ready(true)
    expect(FakeWorker.all).toHaveLength(2)
    worker().emit({ type: 'ready', voiceIds: ['af_heart'] })
    await engine.ready()
  })

  it('starts nothing when it is disposed of while looking for the model', async () => {
    modelIsHere()
    const engine = await started()
    worker().emit({ type: 'crashed', message: 'The graphics device was lost' })
    const ready = engine.ready()
    engine.dispose()
    await expect(ready).rejects.toEqual(aborted)
    expect(FakeWorker.all).toHaveLength(1)
  })
})

describe('dispose', () => {
  it('cancels a download and everything waiting for it', async () => {
    const engine = createKokoroEngine('webgpu')
    const ready = engine.ready()
    const clip = engine.synthesize('a', 'af_heart', signal)
    engine.dispose()
    expect(worker().terminated).toBe(true)
    await expect(ready).rejects.toEqual(aborted)
    await expect(clip).rejects.toEqual(aborted)
  })

  it('rejects running and queued calls, and ignores late messages', async () => {
    const engine = await started()
    const calls = ['a', 'b'].map((t) => engine.synthesize(t, 'af_heart', signal))
    const old = worker()
    engine.dispose()
    old.clip(1)
    for (const call of calls) await expect(call).rejects.toEqual(aborted)
    engine.dispose() // harmless twice
  })
})

describe('modelCached', () => {
  const base = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/'
  const small = ['config.json', 'tokenizer.json', 'tokenizer_config.json']
  const store = (files: Record<string, Response>, exists = true) =>
    vi.stubGlobal('caches', {
      has: async (name: string) => exists && name === 'transformers-cache',
      open: async () => ({ match: async (url: string) => files[url] }),
    })
  const files = (model: string, length = '3') => ({
    ...Object.fromEntries(small.map((f) => [base + f, new Response('{}')])),
    [`${base}onnx/${model}`]: new Response('abc', { headers: { 'content-length': length } }),
  })

  it('is true only for the mode whose files are all there', async () => {
    store(files('model_quantized.onnx'))
    expect([await modelCached('wasm'), await modelCached('webgpu')]).toEqual([true, false])
    store(files('model.onnx'))
    expect([await modelCached('wasm'), await modelCached('webgpu')]).toEqual([false, true])
  })

  it('is false when a small file is missing, the model is cut short or nothing was ever saved', async () => {
    const some: Record<string, Response> = files('model.onnx')
    delete some[`${base}tokenizer.json`]
    store(some)
    expect(await modelCached('webgpu')).toBe(false)
    store(files('model.onnx', '400'))
    expect(await modelCached('webgpu')).toBe(false)
    store(files('model.onnx'), false)
    expect(await modelCached('webgpu')).toBe(false)
  })

  it('is false when storage is missing or blocked', async () => {
    vi.stubGlobal('caches', undefined)
    expect(await modelCached('webgpu')).toBe(false)
    vi.stubGlobal('caches', { has: async () => { throw new DOMException('blocked', 'SecurityError') } })
    expect(await modelCached('webgpu')).toBe(false)
  })
})

describe('cachedVoices', () => {
  const url = (id: string) => `https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/voices/${id}.bin`

  it('lists the voices whose files kokoro-js has saved, which it keeps in a cache of its own', async () => {
    const saved = [url('bm_george'), url('af_bella')]
    const open = vi.fn(async () => ({ match: async (u: string) => (saved.includes(u) ? new Response('x') : undefined) }))
    vi.stubGlobal('caches', { has: async (name: string) => name === 'kokoro-voices', open })
    expect(await cachedVoices()).toEqual(['af_bella', 'bm_george'])
    vi.stubGlobal('caches', { has: async () => false, open })
    expect(await cachedVoices()).toEqual([])
    expect(open).toHaveBeenCalledTimes(1)
    vi.stubGlobal('caches', undefined)
    expect(await cachedVoices()).toEqual([])
  })
})

describe('naturalLiveSupported', () => {
  const mac = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15', platform: 'MacIntel', maxTouchPoints: 0 }

  it('tells phones and tablets from computers', () => {
    const windows = { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0', platform: 'Win32', maxTouchPoints: 10 }
    expect(isPhoneOrTablet(mac)).toBe(false)
    expect(isPhoneOrTablet(windows)).toBe(false) // a touch-screen laptop
    expect(isPhoneOrTablet({ userAgent: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) Chrome/140.0.0.0', platform: 'Linux x86_64', maxTouchPoints: 10 })).toBe(false)
    expect(isPhoneOrTablet({ ...mac, maxTouchPoints: 5 })).toBe(true) // an iPad
    expect(isPhoneOrTablet({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)', platform: 'iPhone', maxTouchPoints: 5 })).toBe(true)
    expect(isPhoneOrTablet({ userAgent: 'Mozilla/5.0 (Linux; Android 16; Pixel Tablet) Chrome/140.0.0.0', platform: 'Linux armv81', maxTouchPoints: 5 })).toBe(true)
    // Android asking for the desktop site
    expect(isPhoneOrTablet({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0', platform: 'Linux armv81', maxTouchPoints: 5 })).toBe(true)
  })

  it('needs a real adapter', async () => {
    const withGpu = (gpu: unknown, nav = mac) => (vi.stubGlobal('navigator', { ...nav, gpu }), naturalLiveSupported())
    const adapter = { info: { isFallbackAdapter: false } }
    expect(await withGpu(undefined)).toBe(false)
    expect(await withGpu({ requestAdapter: async () => null })).toBe(false)
    expect(await withGpu({ requestAdapter: async () => { throw new Error('no') } })).toBe(false)
    expect(await withGpu({ requestAdapter: async () => ({ info: { isFallbackAdapter: true } }) })).toBe(false)
    expect(await withGpu({ requestAdapter: async () => adapter })).toBe(true)
    expect(await withGpu({ requestAdapter: async () => adapter }, { ...mac, maxTouchPoints: 5 })).toBe(false)
  })
})
