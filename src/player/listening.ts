import { LIVE_OK_FACTOR } from '../tts/speedCheck'
import type { SystemEngine } from '../tts/systemEngine'
import type { BufferEngine, Voice, VoiceEngine } from '../tts/types'
import { KOKORO_VOICES } from '../tts/voices'
import { downloadProblem } from './problems'

/** What the reader chose. Everything worth keeping between visits is here. */
export interface Settings {
  /** Which kind of voice to use when both are there. */
  prefer: 'natural' | 'device'
  naturalId: string
  /** Null until a device voice is picked on purpose. */
  deviceId: string | null
  rate: number
}

export interface ListeningState {
  /** The voice to read with right now, or null when there is none to use without asking. */
  voiceId: string | null
  rate: number
  deviceVoices: Voice[]
  /** Empty until they can be used. */
  naturalVoices: Voice[]
  /** True while the browser may still be collecting its voices. */
  searching: boolean
  natural: 'checking' | 'unsupported' | 'available' | 'downloading' | 'starting' | 'ready' | 'slow' | 'failed'
  /** Of the download, from 0 to 1. */
  progress: number
  /** Why getting the natural voices failed. */
  problem: string | null
}

export interface Sources {
  system: SystemEngine
  natural: BufferEngine & { dispose(): void }
  /** Whether natural voices can be fast enough here at all. */
  naturalSupported(): Promise<boolean>
  naturalCached(): Promise<boolean>
  speedFactor(engine: BufferEngine, voiceId: string): Promise<number>
}

/** Holds the voice and speed to read with, and gets the natural voices. One for the whole visit, shared by all documents. */
export class Listening {
  state: ListeningState = {
    voiceId: null, rate: 1, deviceVoices: [], naturalVoices: [], searching: true, natural: 'checking', progress: 0, problem: null,
  }
  #settings: Settings
  #sources: Sources
  #subscribers = new Set<() => void>()
  #attempt = 0
  #started = false

  constructor(sources: Sources, settings: Partial<Settings> = {}) {
    this.#sources = sources
    this.#settings = { prefer: 'natural', naturalId: KOKORO_VOICES[0].id, deviceId: null, rate: 1, ...settings }
    this.state.rate = this.#settings.rate
  }

  get settings(): Settings {
    return { ...this.#settings }
  }

  subscribe = (cb: () => void) => {
    this.#subscribers.add(cb)
    return () => void this.#subscribers.delete(cb)
  }

  /** Looks for voices, and loads the natural ones if they are already on this device. */
  start() {
    if (this.#started) return
    this.#started = true
    const { system, natural } = this.#sources
    const look = () => this.#update({ deviceVoices: system.voices() })
    system.onVoicesChanged(look)
    look()
    void system.ready().then(() => this.#update({ deviceVoices: system.voices(), searching: false }))
    natural.onProgress((frac) => {
      if (this.state.natural === 'downloading') this.#update(frac < 1 ? { progress: frac } : { progress: 1, natural: 'starting' })
    })
    void this.#checkNatural()
  }

  engineOf(voiceId: string): VoiceEngine {
    return KOKORO_VOICES.some((v) => v.id === voiceId) ? this.#sources.natural : this.#sources.system
  }

  choose(voiceId: string) {
    if (this.engineOf(voiceId) === this.#sources.natural) Object.assign(this.#settings, { prefer: 'natural', naturalId: voiceId })
    else Object.assign(this.#settings, { prefer: 'device', deviceId: voiceId })
    this.#update({})
  }

  setRate(rate: number) {
    this.#settings.rate = rate
    this.#update({ rate })
  }

  /** Downloads the natural voices, which also chooses them. */
  download() {
    this.#settings.prefer = 'natural'
    void this.#getNatural('downloading')
  }

  cancelDownload() {
    this.#attempt++
    this.#sources.natural.dispose()
    this.#update({ natural: 'available' })
  }

  async #checkNatural() {
    const { naturalSupported, naturalCached } = this.#sources
    if (!(await naturalSupported())) return this.#update({ natural: 'unsupported' })
    if (await naturalCached()) return this.#getNatural('starting')
    this.#update({ natural: 'available' })
  }

  async #getNatural(natural: 'downloading' | 'starting') {
    const attempt = ++this.#attempt
    const { natural: engine, speedFactor } = this.#sources
    this.#update({ natural, progress: 0, problem: null })
    try {
      await engine.ready()
      if (attempt !== this.#attempt) return
      this.#update({ natural: 'starting' })
      const factor = await speedFactor(engine, this.#settings.naturalId)
      if (attempt !== this.#attempt) return
      if (factor <= LIVE_OK_FACTOR || !this.state.deviceVoices.length) return this.#update({ natural: 'ready', naturalVoices: engine.voices() })
      this.#update({ natural: 'slow' })
      engine.dispose()
    } catch (e) {
      if (attempt === this.#attempt) this.#update({ natural: 'failed', problem: downloadProblem(e as Error) })
    }
  }

  #update(change: Partial<ListeningState>) {
    const state = { ...this.state, ...change }
    this.state = { ...state, voiceId: this.#voiceFor(state) }
    this.#subscribers.forEach((cb) => cb())
  }

  #voiceFor({ naturalVoices, deviceVoices }: ListeningState): string | null {
    const { prefer, naturalId, deviceId } = this.#settings
    const natural = (naturalVoices.find((v) => v.id === naturalId) ?? naturalVoices[0])?.id
    const device = (deviceVoices.find((v) => v.id === deviceId) ?? deviceVoices.find((v) => !v.online))?.id
    return (prefer === 'natural' ? (natural ?? device) : (device ?? natural)) ?? null
  }
}
