import type { Listening } from '../player/listening'
import { exportProblem } from '../player/problems'
import { SECS_PER_CHAR, spokenFrom } from '../player/timeline'
import type { DocText, Position } from '../text/types'
import { unlessAborted } from '../tts/abort'
import type { KokoroMode } from '../tts/kokoroModel'
import type { BufferEngine } from '../tts/types'
import { fileNameFor, makingTime } from './facts'
import { guardPage, keepAwake, saveFile } from './page'

export interface ExportSources {
  naturalSupported(): Promise<boolean>
  naturalCached(): Promise<boolean>
  /** The smaller model, which runs anywhere, for devices that cannot read aloud with natural voices. */
  createSmall(): BufferEngine & { dispose(): void }
  smallCached(): Promise<boolean>
}

/** Everything about an export is settled when it starts, whatever is opened or chosen afterwards. */
export interface ExportRequest {
  doc: DocText
  pdfName: string
  from: Position | null
  voiceId: string
  mode: KokoroMode
  /** The model is not on this device yet. */
  downloads: boolean
}

export interface ExportState {
  step: 'idle' | 'loading' | 'making' | 'done' | 'failed'
  fileName: string
  mode: KokoroMode
  downloads: boolean
  /** Of the download while loading, of the text while making. */
  fraction: number
  secsLeft: number
  problem: string | null
  file: { url: string; megabytes: number } | null
}

const IDLE: ExportState = { step: 'idle', fileName: '', mode: 'wasm', downloads: false, fraction: 0, secsLeft: 0, problem: null, file: null }
/** The speed is taken from this many sentences, so that a pause such as the computer sleeping is soon forgotten. */
const MEASURED = 20
/** Safari still reads the file some time after the download has begun. */
const KEEP_URL_MS = 60_000

/** Makes one MP3 at a time. One for the whole visit, so that opening another document does not disturb it. */
export class Exporter {
  state: ExportState = IDLE
  #listening: Pick<Listening, 'lend' | 'factor'>
  #sources: ExportSources
  #subscribers = new Set<() => void>()
  #stop = new AbortController()
  #last: ExportRequest | null = null
  /** Seconds of work per character, as measured in this visit. */
  #speed: Partial<Record<KokoroMode, number>> = {}

  constructor(listening: Pick<Listening, 'lend' | 'factor'>, sources: ExportSources) {
    this.#listening = listening
    this.#sources = sources
  }

  subscribe = (cb: () => void) => {
    this.#subscribers.add(cb)
    return () => void this.#subscribers.delete(cb)
  }

  /** Which model an export would use here, and whether it is already on this device. */
  async plan(): Promise<{ mode: KokoroMode; cached: boolean }> {
    const { naturalSupported, naturalCached, smallCached } = this.#sources
    if (await naturalSupported()) return { mode: 'webgpu', cached: await naturalCached() }
    return { mode: 'wasm', cached: await smallCached() }
  }

  /** How long it takes to make so much text, not counting a download. */
  secsFor(chars: number, mode: KokoroMode, slow = false): number {
    return chars * (this.#speed[mode] ?? SECS_PER_CHAR * makingTime(mode, { factor: this.#listening.factor, slow }))
  }

  start(request: ExportRequest) {
    if (this.state.step === 'loading' || this.state.step === 'making') return
    this.reset()
    this.#last = request
    this.#stop = new AbortController()
    void this.#run(request, this.#stop.signal)
  }

  retry() {
    if (this.#last) this.start(this.#last)
  }

  cancel() {
    this.#stop.abort()
    this.reset()
  }

  /** Forgets a file that is done, or one that failed. */
  reset() {
    const { file } = this.state
    if (file) setTimeout(() => URL.revokeObjectURL(file.url), KEEP_URL_MS)
    this.#set(IDLE)
  }

  async #run({ doc, pdfName, from, voiceId, mode, downloads }: ExportRequest, signal: AbortSignal) {
    const over = new AbortController()
    const end = () => {
      if (over.signal.aborted) return
      over.abort()
      release()
    }
    let release = () => {}
    signal.addEventListener('abort', end) // at once: a clip being made can only be stopped by ending the engine
    const set = (change: Partial<ExportState>) => {
      if (!signal.aborted) this.#set({ ...this.state, ...change })
    }
    set({ step: 'loading', fileName: fileNameFor(pdfName), mode, downloads })
    guardPage(over.signal)
    keepAwake(over.signal)
    try {
      const voice = mode === 'webgpu' ? this.#listening.lend() : this.#small()
      release = voice.release
      const { engine } = voice
      engine.onProgress((fraction) => this.state.step === 'loading' && set({ fraction }))
      const [{ exportDoc }] = await unlessAborted(Promise.all([import('./exportDoc'), engine.ready()]), signal)

      const { measure, left } = this.#measure(doc, from, mode)
      set({ step: 'making', ...left(0) })
      const blob = await exportDoc(doc, engine, voiceId, from, (done) => {
        measure(done)
        set(left(done))
      }, signal)
      const file = { url: URL.createObjectURL(blob), megabytes: blob.size / 1e6 }
      set({ step: 'done', file })
      saveFile(file.url, this.state.fileName)
    } catch (e) {
      if (signal.aborted) return
      console.error(e)
      set({ step: 'failed', problem: exportProblem(e as Error, this.state.step === 'making' ? 'making' : 'loading') })
    } finally {
      end()
    }
  }

  #small() {
    const engine = this.#sources.createSmall()
    return { engine, release: () => engine.dispose() }
  }

  /** Follows how fast the text is being made. */
  #measure(doc: DocText, from: Position | null, mode: KokoroMode) {
    let chars = 0
    const upTo = [0, ...spokenFrom(doc, from).map(({ text }) => (chars += text.length))]
    const marks = [{ at: performance.now(), chars: 0 }]
    return {
      measure: (done: number) => {
        marks.push({ at: performance.now(), chars: upTo[done] })
        if (marks.length > MEASURED + 1) marks.shift()
        const [first, last] = [marks[0], marks.at(-1)!]
        this.#speed[mode] = (last.at - first.at) / 1000 / (last.chars - first.chars)
      },
      left: (done: number) => ({ fraction: upTo[done] / chars, secsLeft: this.secsFor(chars - upTo[done], mode) }),
    }
  }

  #set(state: ExportState) {
    this.state = state
    this.#subscribers.forEach((cb) => cb())
  }
}
