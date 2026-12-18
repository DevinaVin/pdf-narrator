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
  /** Natural voices were measured to be too slow here, which spares loading them on the next visit just to find out again. */
  slow: boolean
}

export const DEFAULT_SETTINGS: Readonly<Settings> = { prefer: 'natural', naturalId: KOKORO_VOICES[0].id, deviceId: null, rate: 1, slow: false }
export const RATE = { min: 0.5, max: 2, step: 0.1 }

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
  /** Natural voices are slow here. With `natural: 'ready'` they are used all the same, for want of another voice. */
  slow: boolean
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

/** One measurement can be spoiled by something else the computer is doing. */
const SPEED_CHECKS = 3

/** Holds the voice and speed to read with, and gets the natural voices. One for the whole visit, shared by all documents. */
export class Listening {
  state: ListeningState = {
    voiceId: null, rate: 1, deviceVoices: [], naturalVoices: [], searching: true, natural: 'checking', slow: false, progress: 0, problem: null,
  }
  #settings: Settings
  #sources: Sources
  #subscribers = new Set<() => void>()
  #attempt = 0
  #started = false

  constructor(sources: Sources, settings: Partial<Settings> = {}) {
    this.#sources = sources
    this.#settings = { ...DEFAULT_SETTINGS, ...settings }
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

  /** Loads and measures them again, after they were slow. */
  async retryNatural() {
    this.#settings.prefer = 'natural'
    this.#update({ natural: 'starting' })
    if (await this.#sources.naturalCached()) return this.#getNatural('starting')
    this.#update({ natural: 'available' }) // gone meanwhile: the download button says how large it is
  }

  cancelDownload() {
    this.#attempt++
    this.#sources.natural.dispose()
    this.#update({ natural: 'available' })
  }

  async #checkNatural() {
    const { naturalSupported, naturalCached } = this.#sources
    if (!(await naturalSupported())) return this.#update({ natural: 'unsupported' })
    if (!(await naturalCached())) return this.#update({ natural: 'available' })
    if (this.#settings.slow && (await this.#hasDeviceVoice())) return this.#update({ natural: 'slow', slow: true })
    return this.#getNatural('starting')
  }

  async #getNatural(natural: 'downloading' | 'starting') {
    const attempt = ++this.#attempt
    const { natural: engine, speedFactor } = this.#sources
    this.#update({ natural, progress: 0, problem: null })
    try {
      await engine.ready()
      if (attempt !== this.#attempt) return
      this.#update({ natural: 'starting' })
      let slow = true
      for (let i = 0; slow && i < SPEED_CHECKS; i++) {
        slow = (await speedFactor(engine, this.#settings.naturalId)) > LIVE_OK_FACTOR
        if (attempt !== this.#attempt) return
      }
      const useless = slow && (await this.#hasDeviceVoice())
      if (attempt !== this.#attempt) return
      this.#settings.slow = slow
      if (!useless) return this.#update({ natural: 'ready', slow, naturalVoices: engine.voices() })
      this.#update({ natural: 'slow', slow })
      engine.dispose()
    } catch (e) {
      if (attempt === this.#attempt) this.#update({ natural: 'failed', problem: downloadProblem(e as Error) })
    }
  }

  /** Whether there is a voice to read with instead, once the browser has had time to find them. */
  async #hasDeviceVoice() {
    await this.#sources.system.ready()
    return !!this.#deviceVoice(this.#sources.system.voices())
  }

  /** The chosen one, or the best that keeps the text on this device. An online one counts only while it is the last choice. */
  #deviceVoice(voices: Voice[]) {
    const { deviceId, prefer } = this.#settings
    return (voices.find((v) => v.id === deviceId && (!v.online || prefer === 'device')) ?? voices.find((v) => !v.online))?.id
  }

  #update(change: Partial<ListeningState>) {
    const state = { ...this.state, ...change }
    this.state = { ...state, voiceId: this.#voiceFor(state) }
    this.#subscribers.forEach((cb) => cb())
  }

  #voiceFor({ naturalVoices, deviceVoices }: ListeningState): string | null {
    const { prefer, naturalId } = this.#settings
    const natural = (naturalVoices.find((v) => v.id === naturalId) ?? naturalVoices[0])?.id
    const device = this.#deviceVoice(deviceVoices)
    return (prefer === 'natural' ? (natural ?? device) : (device ?? natural)) ?? null
  }
}
