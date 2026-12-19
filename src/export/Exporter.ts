import type { Listening } from '../player/listening'
import { exportProblem } from '../player/problems'
import { SECS_PER_CHAR, spokenFrom } from '../player/timeline'
import type { DocText, Position } from '../text/types'
import { unlessAborted } from '../tts/abort'
import type { KokoroMode } from '../tts/kokoroModel'
import type { BufferEngine } from '../tts/types'
import { fileNameFor, makingTime, modelPlace, type ModelPlace } from './facts'
import { guardPage, keepAwake, saveFile } from './page'

export interface ExportSources {
  naturalSupported(): Promise<boolean>
  naturalCached(): Promise<boolean>
  /** The natural voices whose own small files are on this device. */
  cachedVoices(): Promise<string[]>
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
  /** Where the model was when the reader agreed. */
  model: ModelPlace
}

export interface Plan {
  mode: KokoroMode
  cached: boolean
  voices: string[]
}

type ListeningPart = Pick<Listening, 'lend' | 'factor' | 'state'>

export interface ExportState {
  step: 'idle' | 'loading' | 'making' | 'done' | 'failed'
  fileName: string
  mode: KokoroMode
  model: ModelPlace
  /** Of the download while loading, of the text while making. */
  fraction: number
  secsLeft: number
  problem: string | null
  file: { url: string; megabytes: number } | null
  /** An export to ask about once more, because trying it again needs a download. */
  again: ExportRequest | null
}

const IDLE: ExportState = { step: 'idle', fileName: '', mode: 'wasm', model: 'here', fraction: 0, secsLeft: 0, problem: null, file: null, again: null }
/** The speed is taken from this many sentences, so that a pause such as the computer sleeping is soon forgotten. */
const MEASURED = 20
/** Safari still reads the file some time after the download has begun. */
const KEEP_URL_MS = 60_000

/** Makes one MP3 at a time. One for the whole visit, so that opening another document does not disturb it. */
export class Exporter {
  state: ExportState = IDLE
  #listening: ListeningPart
  #sources: ExportSources
  #subscribers = new Set<() => void>()
  #stop = new AbortController()
  #last: ExportRequest | null = null
  /** Seconds of work per character, as measured in this visit. */
  #speed: Partial<Record<KokoroMode, number>> = {}

  constructor(listening: ListeningPart, sources: ExportSources) {
    this.#listening = listening
    this.#sources = sources
  }

  subscribe = (cb: () => void) => {
    this.#subscribers.add(cb)
    return () => void this.#subscribers.delete(cb)
  }

  /** Which model an export would use here, and what is already on this device. */
  async plan(): Promise<Plan> {
    const { naturalSupported, naturalCached, smallCached, cachedVoices } = this.#sources
    const live = await naturalSupported()
    const [cached, voices] = await Promise.all([live ? naturalCached() : smallCached(), cachedVoices()])
    return { mode: live ? 'webgpu' : 'wasm', cached, voices }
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

  /** Does the failed export again, or asks about it first when it would have to download the model. */
  async retry() {
    const failed = this.state
    const plan = await this.plan()
    if (this.state !== failed || !this.#last) return
    const model = modelPlace(plan, this.#listening.state.natural)
    if (model === 'missing') this.revise()
    else this.start({ ...this.#last, mode: plan.mode, model })
  }

  /** Asks about the failed export once more, so that something else can be chosen. */
  revise() {
    this.#set({ ...IDLE, again: this.#last })
  }

  cancel() {
    this.#stop.abort()
    this.reset()
  }

  /** Forgets a file that is done, or an export that failed. */
  reset() {
    const { file } = this.state
    if (file) setTimeout(() => URL.revokeObjectURL(file.url), KEEP_URL_MS)
    this.#set(IDLE)
  }

  async #run({ doc, pdfName, from, voiceId, mode, model }: ExportRequest, signal: AbortSignal) {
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
    const fraction = model === 'coming' ? this.#listening.state.progress : 0
    set({ step: 'loading', fileName: fileNameFor(pdfName), mode, model, fraction })
    guardPage(over.signal)
    keepAwake(over.signal)
    try {
      const voice = mode === 'webgpu' ? this.#listening.lend() : this.#small()
      release = voice.release
      const { engine } = voice
      engine.onProgress((fraction) => this.state.step === 'loading' && set({ fraction }))
      const [{ exportDoc }] = await unlessAborted(Promise.all([import('./exportDoc'), engine.ready(model !== 'here')]), signal)

      const { measure, left } = this.#measure(doc, from, mode, () => voice.waited)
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
    return { engine, release: () => engine.dispose(), waited: 0 }
  }

  /** Follows how fast the text is being made. The time left includes waiting for the reader, as it has been lately. */
  #measure(doc: DocText, from: Position | null, mode: KokoroMode, waited: () => number) {
    let chars = 0
    const upTo = [0, ...spokenFrom(doc, from).map(({ text }) => (chars += text.length))]
    const mark = (done: number) => ({ at: performance.now(), waited: waited(), chars: upTo[done] })
    const marks = [mark(0)]
    let pace: number | null = null
    return {
      measure: (done: number) => {
        marks.push(mark(done))
        if (marks.length > MEASURED + 1) marks.shift()
        const [first, last] = [marks[0], marks.at(-1)!]
        const secs = (last.at - first.at) / 1000
        pace = secs / (last.chars - first.chars)
        this.#speed[mode] = (secs - (last.waited - first.waited) / 1000) / (last.chars - first.chars)
      },
      left: (done: number) => {
        const rest = chars - upTo[done]
        return { fraction: upTo[done] / chars, secsLeft: pace === null ? this.secsFor(rest, mode) : rest * pace }
      },
    }
  }

  #set(state: ExportState) {
    this.state = state
    this.#subscribers.forEach((cb) => cb())
  }
}
