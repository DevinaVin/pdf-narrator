import { nextTask } from '../nextTask'
import { unlessAborted } from '../tts/abort'
import { joinSpeech } from '../tts/speech'
import { ModelGoneError } from '../tts/kokoroEngine'
import { LIVE_OK_FACTOR } from '../tts/speedCheck'
import type { SystemEngine } from '../tts/systemEngine'
import type { BufferEngine, Clip, Voice, VoiceEngine } from '../tts/types'
import { KOKORO_VOICES, splitForVoice } from '../tts/voices'
import { downloadProblem, isNetwork } from './problems'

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

/** Goes together: half of one choice and half of another could be a voice that nobody picked. */
type VoiceChoice = Pick<Settings, 'prefer' | 'naturalId' | 'deviceId'>
export type SettingsChange = VoiceChoice | Pick<Settings, 'rate'> | Pick<Settings, 'slow'>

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
  /** The natural voices that can speak without downloading their file. */
  cachedVoices(): Promise<string[]>
  speedFactor(engine: BufferEngine, voiceId: string): Promise<number>
}

/** The shared natural voice, as an export uses it. */
export interface Loan {
  engine: BufferEngine
  /** Has to be called when the export is over, also after a failure. */
  release(): void
  /** Milliseconds that the export had to wait for reading so far. */
  waited: number
}

/** One measurement can be spoiled by something else the computer is doing. */
const SPEED_CHECKS = 3

/** Holds the voice and speed to read with, and gets the natural voices. One for the whole visit, shared by all documents. */
export class Listening {
  state: ListeningState = {
    voiceId: null, rate: 1, deviceVoices: [], naturalVoices: [], searching: true, natural: 'checking', slow: false, progress: 0, problem: null,
  }
  #settings: Settings
  #save: (change: SettingsChange) => void
  #sources: Sources
  /** What everyone else speaks with: the engine, with the speed check that could not be made yet. */
  #natural: BufferEngine
  #unmeasured = false
  #measuring: Promise<void> | null = null
  /** Seconds of work per second of speech, once measured. */
  factor: number | null = null
  /** Clips being made to listen to, and speed checks. The engine is kept for them, and exports wait for them. */
  #clips = 0
  #whenQuiet: (() => void)[] = []
  /** Exports that use the engine, which is kept for them too. */
  #loans = new Map<Loan, (frac: number) => void>()
  #subscribers = new Set<() => void>()
  #attempt = 0
  #started = false

  /** `save` is called with what the reader changes, and with what was measured. Never with a voice that only fills in for another. */
  constructor(sources: Sources, settings: Partial<Settings> = {}, save: (change: SettingsChange) => void = () => {}) {
    this.#sources = sources
    this.#save = save
    this.#natural = { ...sources.natural, ready: () => this.#ready(), synthesize: (...args) => this.#synthesize(...args) }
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
      this.#loans.forEach((cb) => cb(frac))
      if (this.state.natural === 'downloading') this.#update(frac < 1 ? { progress: frac } : { progress: 1, natural: 'starting' })
    })
    void this.#checkNatural()
  }

  engineOf(voiceId: string): VoiceEngine {
    return KOKORO_VOICES.some((v) => v.id === voiceId) ? this.#natural : this.#sources.system
  }

  choose(voiceId: string) {
    this.#choose(this.engineOf(voiceId) === this.#natural ? { prefer: 'natural', naturalId: voiceId } : { prefer: 'device', deviceId: voiceId })
    this.#update({})
  }

  setRate(rate: number) {
    this.#settings.rate = rate
    this.#save({ rate })
    this.#update({ rate })
  }

  #choose(choice: Partial<VoiceChoice>) {
    const { prefer, naturalId, deviceId } = Object.assign(this.#settings, choice)
    this.#save({ prefer, naturalId, deviceId })
  }

  /** Downloads the natural voices, which also chooses them. */
  download() {
    this.#choose({ prefer: 'natural' })
    void this.#getNatural('downloading')
  }

  /** Loads and measures them again, after they were slow. */
  async retryNatural() {
    this.#choose({ prefer: 'natural' })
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
    const { natural: engine, cachedVoices } = this.#sources
    this.#unmeasured = false
    this.#measuring = null
    this.#update({ natural, progress: 0, problem: null })
    try {
      await engine.ready(natural === 'downloading')
      if (attempt !== this.#attempt) return
      this.#update({ natural: 'starting' })
      const { naturalId } = this.#settings
      const cached = await cachedVoices()
      if (attempt !== this.#attempt) return
      // Only a download the reader asked for may get the file of a voice as well.
      const voiceId = cached.includes(naturalId) || natural === 'downloading' ? naturalId : cached[0]
      if (voiceId && (await this.#measure(voiceId))) return
      if (attempt !== this.#attempt) return
      this.#unmeasured = true
      this.#update({ natural: 'ready', slow: this.#settings.slow, naturalVoices: engine.voices() })
    } catch (e) {
      if (attempt === this.#attempt) this.#update({ natural: 'failed', problem: downloadProblem(e as Error) })
    }
  }

  /** Finds out whether natural voices are fast enough, and leaves them if not. False when the file of the voice could not be had. */
  async #measure(voiceId: string): Promise<boolean> {
    const attempt = this.#attempt
    const { natural: engine, speedFactor } = this.#sources
    let slow = true
    this.#clips++ // an export in between would make it look slow
    try {
      for (let i = 0; slow && i < SPEED_CHECKS; i++) {
        this.factor = await speedFactor(engine, voiceId)
        slow = this.factor > LIVE_OK_FACTOR
        if (attempt !== this.#attempt) return true
      }
    } catch (e) {
      if (isNetwork(e as Error)) return false
      throw e
    } finally {
      this.#clipDone()
    }
    const useless = slow && (await this.#hasDeviceVoice())
    if (attempt !== this.#attempt) return true
    this.#unmeasured = false
    this.#settings.slow = slow
    this.#save({ slow })
    this.#update(useless ? { natural: 'slow', slow, naturalVoices: [] } : { natural: 'ready', slow, naturalVoices: engine.voices() })
    this.#letGo()
    return true
  }

  /** Also starts the voices again after a crash. If that needs a download, they have to be asked for anew. */
  async #ready(agreed = false) {
    try {
      await this.#sources.natural.ready(agreed)
    } catch (e) {
      if (e instanceof ModelGoneError) this.#update({ natural: 'available', naturalVoices: [] })
      throw e
    }
  }

  /** Makes a clip, after the speed check if that had to wait for a voice to be played. */
  async #synthesize(text: string, voiceId: string, signal: AbortSignal) {
    this.#clips++
    try {
      if (this.#unmeasured) {
        // If it fails, the clip itself will tell what is wrong.
        this.#measuring ??= this.#measure(voiceId).then(() => {}, () => {}).finally(() => (this.#measuring = null))
        await unlessAborted(this.#measuring, signal)
      }
      return await this.#sources.natural.synthesize(text, voiceId, signal)
    } finally {
      this.#clipDone()
      this.#letGo()
    }
  }

  /** Frees the memory of voices that are too slow, once nothing is being made with them. */
  #letGo() {
    if (this.state.natural === 'slow' && !this.#clips && !this.#loans.size) this.#sources.natural.dispose()
  }

  #clipDone() {
    if (--this.#clips) return
    // Reading asks for its next clip as soon as it has this one.
    void nextTask().then(() => {
      if (!this.#clips) this.#whenQuiet.splice(0).forEach((go) => go())
    })
  }

  /**
   * Shares the engine with an export. It makes one clip at a time, so the export asks for a long
   * sentence piece by piece, and waits before each while a clip is needed to listen to. What the
   * export downloads can be listened to as well.
   */
  lend(): Loan {
    const { natural } = this.#sources
    const whenFree = async (signal: AbortSignal) => {
      const since = performance.now()
      while (this.#clips) await unlessAborted(new Promise<void>((go) => this.#whenQuiet.push(go)), signal)
      loan.waited += performance.now() - since
    }
    const loan: Loan = {
      waited: 0,
      engine: {
        ...natural,
        onProgress: (cb) => void this.#loans.set(loan, cb),
        ready: async (agreed) => {
          await this.#ready(agreed)
          if (this.state.natural === 'available' || this.state.natural === 'failed') void this.#getNatural('starting')
        },
        synthesize: async (text, voiceId, signal) => {
          const clips: Clip[] = []
          for (const piece of splitForVoice(text)) {
            await whenFree(signal)
            clips.push(await natural.synthesize(piece, voiceId, signal))
          }
          const spoken = clips.filter((clip) => !clip.silent)
          return spoken.length ? { ...spoken[0], samples: joinSpeech(spoken.map((clip) => clip.samples)) } : clips[0]
        },
      },
      release: () => {
        if (!this.#loans.delete(loan) || this.#loans.size || this.#clips) return
        if (!['downloading', 'starting', 'ready'].includes(this.state.natural)) natural.dispose()
      },
    }
    this.#loans.set(loan, () => {})
    return loan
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
