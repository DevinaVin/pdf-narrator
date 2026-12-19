import { abortError } from './abort'
import { KOKORO_MODEL, MODEL_MB, type FromWorker, type KokoroMode, type ToWorker } from './kokoroModel'
import type { BufferEngine, Clip } from './types'
import { KOKORO_VOICES } from './voices'

/** The voice crashed, and its model could not be kept on this device. Getting it again is up to the reader. */
export class ModelGoneError extends Error {
  constructor() {
    super('The natural voice stopped, and its model is gone')
  }
}

interface Job {
  text: string
  voiceId: string
  resolve(clip: Clip): void
  reject(error: Error): void
}

/**
 * The natural voice, running in a worker. Nothing is loaded until `ready()` is called, and calling
 * it again after a failure, a crash or `dispose()` starts afresh. See `ModelGoneError` for a crash.
 */
export function createKokoroEngine(mode: KokoroMode): BufferEngine & { dispose(): void } {
  const listeners = new Set<(frac: number) => void>()
  let voices = KOKORO_VOICES
  let worker: Worker | null = null
  let loading: Promise<void> | null = null
  let rejectLoading = (_: Error) => {}
  let loaded = false
  let crashed = false // after it was loaded, until it is loaded again
  let queue: Job[] = []
  let running: Job | null = null // stays set after an abort, until the worker is free again

  const send = (message: ToWorker) => worker?.postMessage(message)

  function next() {
    if (!loaded || running) return
    running = queue.shift() ?? null
    if (running) send({ type: 'speak', text: running.text, voiceId: running.voiceId })
  }

  function stop(error: Error) {
    worker?.terminate()
    worker = null
    loading = null
    loaded = false
    const jobs = running ? [running, ...queue] : queue
    running = null
    queue = []
    rejectLoading(error)
    for (const job of jobs) job.reject(error)
  }

  function restart(): Promise<void> {
    const current: Promise<void> = modelCached(mode).then((here) => {
      if (loading !== current) throw abortError() // disposed of meanwhile
      try {
        if (!here) throw new ModelGoneError()
        return start()
      } catch (e) {
        stop(e as Error)
        throw e
      }
    })
    return current
  }

  function start() {
    const current = (worker = new Worker(new URL('./kokoro.worker.ts', import.meta.url), { type: 'module' }))
    const track = trackDownload(mode, (frac) => listeners.forEach((cb) => cb(frac)))
    const crash = (why: string) => {
      crashed ||= loaded
      stop(new Error(`The natural voice stopped: ${why}`))
    }
    return new Promise<void>((resolve, reject) => {
      rejectLoading = reject
      current.onmessage = ({ data }: MessageEvent<FromWorker>) => {
        if (current !== worker) return
        switch (data.type) {
          case 'progress':
            return track(data.file, data.loaded, data.total)
          case 'ready':
            voices = KOKORO_VOICES.filter((v) => data.voiceIds.includes(v.id))
            loaded = true
            crashed = false
            resolve()
            return next()
          case 'failed':
            return stop(new Error(`The natural voice could not be loaded: ${data.message}`))
          case 'crashed':
            return crash(data.message)
        }
        const job = running
        running = null
        if (data.type === 'clip') job?.resolve({ samples: data.samples, sampleRate: data.sampleRate, silent: data.silent })
        else job?.reject(new Error(`The natural voice could not read this text: ${data.message}`))
        next()
      }
      current.onerror = (e) => {
        e.preventDefault()
        if (current === worker) crash(e.message || 'its program could not be started')
      }
      send({ type: 'load', mode })
    })
  }

  return {
    kind: 'buffer',
    voices: () => voices,
    ready(agreed = false) {
      try {
        return (loading ??= crashed && !agreed ? restart() : start())
      } catch (e) {
        return Promise.reject(new Error(`The natural voice could not be loaded: ${(e as Error).message}`))
      }
    },
    onProgress: (cb) => void listeners.add(cb),
    synthesize(text, voiceId, signal) {
      return new Promise<Clip>((resolve, reject) => {
        if (signal.aborted) return reject(abortError())
        if (!loading) return reject(new Error('The natural voice has not been loaded'))
        const onAbort = () => {
          if (job === running) send({ type: 'cancel' })
          else queue = queue.filter((j) => j !== job)
          reject(abortError())
        }
        const settled = () => signal.removeEventListener('abort', onAbort)
        const job: Job = {
          text,
          voiceId,
          resolve: (clip) => (settled(), resolve(clip)),
          reject: (error) => (settled(), reject(error)),
        }
        signal.addEventListener('abort', onAbort, { once: true })
        queue.push(job)
        next()
      })
    },
    /** Frees the model's memory, and cancels a download and all speech in progress. */
    dispose() {
      crashed = false
      stop(abortError())
    },
  }
}

/** Turns progress on separate files into one fraction, by size, that only ever grows. */
function trackDownload(mode: KokoroMode, report: (frac: number) => void) {
  // The model is counted from the start, before its exact size is known: the rest is tiny.
  const files = new Map([[KOKORO_MODEL[mode].file as string, { loaded: 0, total: MODEL_MB[mode] * 1e6 }]])
  let reported = 0
  return (file: string, loaded: number, total: number) => {
    files.set(file, { loaded, total })
    const sum = (key: 'loaded' | 'total') => [...files.values()].reduce((n, f) => n + f[key], 0)
    const frac = Math.min(1, sum('loaded') / sum('total'))
    // The browser reports thousands of small steps.
    if (frac >= reported + 0.001 || (frac === 1 && reported < 1)) report((reported = frac))
  }
}

/**
 * Whether all of the model is already on this device, so that `ready()` downloads nothing.
 * transformers.js saves a file only once it is complete, under its address; the size is compared
 * anyway, in case the browser was stopped while saving.
 */
export async function modelCached(mode: KokoroMode): Promise<boolean> {
  const { repo, file } = KOKORO_MODEL[mode]
  const saved = 'transformers-cache'
  try {
    if (!(await caches.has(saved))) return false // opening it would create it
    const cache = await caches.open(saved)
    const find = (name: string) => cache.match(`https://huggingface.co/${repo}/resolve/main/${name}`)
    const [model, ...small] = await Promise.all([file, 'config.json', 'tokenizer.json', 'tokenizer_config.json'].map(find))
    if (!model || small.some((f) => !f)) return false
    const size = (await model.blob()).size
    return size > 0 && size === Number(model.headers.get('content-length') ?? size)
  } catch {
    return false // storage is missing or blocked
  }
}

/** The natural voices whose files are on this device. kokoro-js gets each when it is first used, and keeps them apart from the model. */
export async function cachedVoices(): Promise<string[]> {
  const saved = 'kokoro-voices'
  try {
    if (!(await caches.has(saved))) return []
    const cache = await caches.open(saved)
    const files = await Promise.all(
      KOKORO_VOICES.map(({ id }) => cache.match(`https://huggingface.co/${KOKORO_MODEL.webgpu.repo}/resolve/main/voices/${id}.bin`)),
    )
    return KOKORO_VOICES.filter((_, i) => files[i]).map((v) => v.id)
  } catch {
    return []
  }
}

type Device = Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'>

/** iPads say they are Macs, and Android tablets can say they are Linux computers. */
export function isPhoneOrTablet({ userAgent, platform, maxTouchPoints }: Device): boolean {
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(userAgent)) return true
  return maxTouchPoints > 1 && /^Mac|^Linux (arm|aarch)/i.test(platform)
}

/**
 * Whether this device has what live natural voices need. The adapter's limits are not checked: the
 * largest buffer in use is 42 MiB, and every adapter allows at least 128 MiB.
 */
export async function naturalLiveSupported(): Promise<boolean> {
  if (isPhoneOrTablet(navigator)) return false
  try {
    const adapter = await navigator.gpu?.requestAdapter()
    return !!adapter && !adapter.info.isFallbackAdapter // a fallback is the processor pretending
  } catch {
    return false
  }
}
