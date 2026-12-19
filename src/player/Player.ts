import { toWav } from '../audio/wav'
import { movePlace } from '../text/place'
import type { DocText, Position } from '../text/types'
import type { BufferEngine, VoiceEngine } from '../tts/types'
import { ClipQueue, type Clip } from './ClipQueue'
import { nearestSpoken, secsBefore, seekBy, startFrom, textFrom } from './timeline'

export type PlayerState = 'playing' | 'paused' | 'loading' | 'ended'

const LOOKAHEAD = 3
/** Clips kept behind the position, so that going back 10 s needs no waiting. */
const KEEP_BEHIND = 5
/** Further into a sentence than this, "previous" goes to its start. */
const RESTART_SECS = 2

/**
 * Where to play: `s` and `w` say which clip, `offset` how far into the whole sentence, in seconds at
 * normal speed. `w` is the clicked word, or -1 for a whole sentence.
 */
interface Spot extends Position { offset: number }

interface Seek { from: { s: number; offset: number }; delta: number }

interface Options {
  voiceId: string
  rate: number
  /** Shown in the system's media controls. Without one the player stays out of them. */
  title?: string
  /** Where `resume` starts when nothing was played yet. The beginning if left out. */
  start?: Position
}

/**
 * Reads a document aloud. Sends 'position' (a Position, whose `w` is -1 unless the reader clicked a
 * word in this sentence), 'state' (a PlayerState), 'clipstart' ({text, voiceId}) when a clip really
 * starts to sound, and 'error' (an Error) after stopping at a sentence that could not be read:
 * `resume` tries it again.
 *
 * Sentences follow each other from the sound element's `ended` event alone. Nothing here may wait
 * for timers, animation frames or rendering, because hidden tabs slow those down.
 */
export class Player extends EventTarget {
  #doc: DocText
  #engine: VoiceEngine
  #voiceId: string
  #rate: number
  #audio = new Audio()
  #state: PlayerState = 'paused'
  #spot: Spot
  /** Belongs to what the player is doing right now. Every new intent aborts the one before it. */
  #intent = new AbortController()
  /** The sentence is over, and the page after it is not there yet. */
  #waiting = false
  #life = new AbortController()
  #clips: ClipQueue
  /** The clip in the sound element, if it is the one for `#spot`. */
  #loaded: Clip | null = null
  /** Skips made since sound was last heard, which add up. */
  #seek: Seek | null = null
  /** When the device's voice started this sentence, and at what speed. */
  #live: { since: number; rate: number } | null = null
  #silence = URL.createObjectURL(toWav({ samples: new Float32Array(2400), sampleRate: 24000 }))
  #unlocked = false
  #media: MediaSession | undefined

  constructor(doc: DocText, engine: VoiceEngine, { voiceId, rate, title, start }: Options) {
    super()
    this.#doc = doc
    this.#engine = engine
    this.#voiceId = voiceId
    this.#clips = new ClipQueue(doc)
    this.#tellClips()
    this.#rate = rate
    const first = start ?? { s: this.#spoken(0, 1) ?? 0, w: -1 }
    this.#spot = { ...first, offset: secsBefore(doc, first) }
    this.#audio.preservesPitch = true
    this.#applyRate()
    this.#listen()
    if (title !== undefined) this.#showInSystem(title)
  }

  playFrom(p: Position) {
    if (this.#dead) return
    const at = startFrom(this.#doc, p)
    if (at) this.#play({ ...at, offset: secsBefore(this.#doc, at) })
  }

  pause() {
    if (this.#state !== 'playing' && this.#state !== 'loading') return
    this.#spot.offset = this.#now()
    this.#halt()
    this.#setState('paused')
  }

  resume() {
    if (this.#dead || this.#state === 'playing' || this.#state === 'loading') return
    if (this.#state === 'ended') {
      const first = this.#spoken(0, 1)
      if (first !== null) this.#play({ s: first, w: -1, offset: 0 })
    } else if (this.#loaded) {
      const signal = this.#newIntent()
      this.#setState('loading') // until the browser plays, so that pausing again at once works
      this.#sound(signal, null)
      this.#lookAhead()
    } else {
      this.#play(this.#spot)
    }
  }

  /** Moves by this many seconds of speech at normal speed. While paused it only moves the position. */
  skip(deltaSecs: number) {
    if (this.#dead) return
    const from = this.#seek?.from ?? { s: this.#spot.s, offset: this.#now() }
    const delta = (this.#seek?.delta ?? 0) + deltaSecs
    const durations = new Map(this.#clips.durations)
    const base = secsBefore(this.#doc, this.#spot)
    const loaded = this.#loaded
    if (loaded) durations.set(loaded.s, base + loaded.sound!.secs)
    const to = this.#engine.kind === 'live' && !loaded
      ? { ...seekBy(this.#doc, durations, from, delta), offset: 0 }
      : seekBy(this.#doc, durations, from, delta)

    if (delta > 0 && to.s === this.#doc.sentences.length - 1 && to.offset >= (durations.get(to.s) ?? Infinity)) return this.finish()
    if (loaded && to.s === loaded.s && to.offset >= base) {
      if (this.#seek) this.#seek.delta = delta
      this.#audio.currentTime = to.offset - base
      this.#spot.offset = to.offset
      return
    }
    // The length is a guess, so the target can be the start of the very sentence being read.
    if (delta > 0 && to.s === from.s && to.offset <= from.offset) to.s++
    const s = this.#spoken(to.s, Math.sign(delta) || 1)
    if (s === null && delta > 0) return this.finish()
    const known = s === to.s && this.#clips.durations.has(s)
    this.#move({ s: s ?? this.#spoken(0, 1) ?? 0, w: -1, offset: known ? to.offset : 0 }, { from, delta })
  }

  nextSentence() {
    const next = this.#spoken(this.#spot.s + 1, 1)
    if (!this.#dead && next !== null) this.#move({ s: next, w: -1, offset: 0 })
  }

  prevSentence() {
    if (this.#dead) return
    const previous = this.#now() > RESTART_SECS ? null : this.#spoken(this.#spot.s - 1, -1)
    this.#move({ s: previous ?? this.#spot.s, w: -1, offset: 0 })
  }

  /** Changes the clip being played at once. A device's voice keeps its speed until the next sentence. */
  setRate(r: number) {
    this.#rate = r
    this.#applyRate()
  }

  /** Takes effect from the next sentence, or at once if the current one has no sound yet. Never starts sound. */
  setVoice(id: string, engine = this.#engine) {
    if (this.#dead || (id === this.#voiceId && engine === this.#engine)) return
    this.#voiceId = id
    this.#engine = engine
    this.#tellClips()
    if (!this.#loaded && !this.#live) this.#spot.offset = secsBefore(this.#doc, this.#spot)
    if (this.#state === 'loading') this.#play(this.#spot)
    else if (this.#state === 'playing') this.#lookAhead()
  }

  /** Goes on in another text of the same file, without a break if the sentence being read is the same there. */
  setDoc(doc: DocText) {
    const before = this.#doc
    if (this.#dead || doc === before) return
    const move = (p: Position) => movePlace(before, p, doc)
    const now = this.#loaded ?? this.#spot
    const [to, place] = [move(now), move(this.#spot)]
    const goesOn = !!to && !!place && textFrom(doc, to) === textFrom(before, now)
    const active = this.#state === 'playing' || this.#state === 'loading'
    const inSentence = this.#now() - secsBefore(before, this.#spot)
    if (!goesOn) {
      this.#newIntent()
      this.#loaded = null
    }
    this.#seek = null
    this.#clips.setDoc(doc, move)
    this.#doc = doc
    const spot = place ?? { s: this.#spoken(0, 1) ?? 0, w: -1 }
    this.#spot = { ...spot, offset: secsBefore(doc, spot) + (goesOn ? inSentence : 0) }
    if (!active) return
    if (!goesOn) this.#play(this.#spot)
    else if (this.#waiting) this.#advance()
    else this.#lookAhead()
  }

  /** Stops for good and gives back everything the player holds. */
  destroy() {
    if (this.#dead) return
    this.#halt()
    this.#life.abort()
    this.#loaded = null
    this.#clips.clear()
    this.#audio.removeAttribute('src')
    this.#audio.load()
    URL.revokeObjectURL(this.#silence)
    this.#setState('paused')
  }

  #tellClips() {
    const { kind } = this.#engine
    this.#clips.setVoice(kind === 'buffer' ? { engine: this.#engine as BufferEngine, id: this.#voiceId } : null, this.#loaded)
  }

  get #dead() {
    return this.#life.signal.aborted
  }

  #spoken(s: number, step: number): number | null {
    return nearestSpoken(this.#doc, s, step)
  }

  /** Seconds from the start of the current sentence at normal speed. */
  #now(): number {
    const base = secsBefore(this.#doc, this.#spot)
    if (this.#loaded) return base + this.#audio.currentTime
    if (this.#live) return base + ((performance.now() - this.#live.since) / 1000) * this.#live.rate
    return this.#spot.offset
  }

  #emit(type: string, detail: unknown) {
    this.dispatchEvent(new CustomEvent(type, { detail }))
  }

  #setState(state: PlayerState) {
    if (state === this.#state) return
    this.#state = state
    if (this.#media) this.#media.playbackState = state === 'paused' || state === 'ended' ? 'paused' : 'playing'
    this.#emit('state', state)
  }

  #newIntent(): AbortSignal {
    this.#intent.abort()
    this.#intent = new AbortController()
    this.#live = null
    this.#waiting = false
    return this.#intent.signal
  }

  /** Silence, with nothing left that could start sound by itself or keep the voice busy for long. */
  #halt() {
    this.#newIntent()
    this.#clips.hold()
    this.#audio.pause()
  }

  /** Stops at the end, as if everything had been read. */
  finish() {
    if (this.#dead) return
    const s = this.#spoken(this.#doc.sentences.length - 1, -1) ?? 0
    this.#halt()
    this.#seek = null
    this.#loaded = null
    if (this.#spot.s !== s) this.#emit('position', { s, w: -1 })
    this.#spot = { s, w: -1, offset: this.#clips.durations.get(s) ?? secsBefore(this.#doc, { s, w: this.#doc.sentences[s].words.length }) }
    this.#setState('ended')
  }

  /** Goes somewhere else, and reads on from there if it was reading. */
  #move(spot: Spot, seek: Seek | null = null) {
    if (this.#state === 'playing' || this.#state === 'loading') return this.#play(spot, seek)
    this.#halt()
    this.#loaded = null
    this.#seek = seek
    this.#go(spot)
    this.#setState('paused')
  }

  #go(spot: Spot) {
    this.#spot = { ...spot }
    this.#emit('position', { s: spot.s, w: spot.w })
  }

  #play(spot: Spot, seek: Seek | null = null) {
    const signal = this.#newIntent()
    this.#seek = seek
    // Starts an engine that crashed again, but only when the reader asks for sound. The clip reports a failure.
    if (this.#state !== 'playing' && this.#engine.kind === 'buffer') this.#engine.ready().catch(() => {})
    if (this.#engine.kind === 'live') return this.#speak(this.#engine, spot, signal)

    const clip = this.#clips.now(spot)
    if (clip !== this.#loaded) this.#loaded = null
    if (clip.sound) {
      if (this.#state !== 'playing') this.#setState('loading')
      this.#go(spot)
      this.#sound(signal, clip)
    } else {
      this.#audio.pause()
      this.#setState('loading')
      this.#go(spot)
      this.#unlock()
      clip.done.then(
        () => !signal.aborted && this.#sound(signal, clip),
        (e) => !signal.aborted && this.#fail(e),
      )
    }
    this.#lookAhead()
  }

  /** Plays `clip` from the current spot, or goes on with the loaded one when it is null. */
  #sound(signal: AbortSignal, clip: Clip | null) {
    const audio = this.#audio
    let started: (() => void) | undefined
    if (clip) {
      const { url, secs } = clip.sound!
      const at = Math.min(secs, Math.max(0, this.#spot.offset - secsBefore(this.#doc, clip)))
      if (clip !== this.#loaded) {
        audio.src = url
        this.#applyRate()
      }
      if (clip !== this.#loaded || at === 0) started = () => this.#emit('clipstart', { text: clip.text, voiceId: clip.voiceId })
      this.#loaded = clip
      if (audio.currentTime !== at) audio.currentTime = at
    }
    audio.play().then(
      () => {
        this.#unlocked = true
        if (signal.aborted) return
        this.#seek = null
        started?.()
        this.#setState('playing')
      },
      (e: Error) => {
        if (signal.aborted) return
        // The browser wants a click first, or something else stopped the sound before it began.
        if (e.name === 'NotAllowedError' || e.name === 'AbortError') this.pause()
        else this.#fail(e)
      },
    )
  }

  #speak(engine: Extract<VoiceEngine, { kind: 'live' }>, spot: Spot, signal: AbortSignal) {
    const { s, w } = spot
    const text = textFrom(this.#doc, spot)
    this.#audio.pause()
    this.#loaded = null
    if (this.#state !== 'playing') this.#setState('loading')
    this.#go({ s, w, offset: secsBefore(this.#doc, spot) })
    this.#unlock()
    this.#live = { since: performance.now(), rate: this.#rate }
    const spoken = engine.speak(text, this.#voiceId, this.#rate, signal)
    this.#seek = null
    this.#emit('clipstart', { text, voiceId: this.#voiceId })
    this.#setState('playing')
    spoken.then(
      () => !signal.aborted && this.#advance(),
      (e: Error) => {
        if (signal.aborted) return
        if (e.name === 'AbortError') this.pause() // something else took the device's voice
        else this.#fail(e)
      },
    )
  }

  #advance() {
    const next = this.#spoken(this.#spot.s + 1, 1)
    if (this.#pendingBefore(next)) {
      this.#newIntent()
      this.#waiting = true
      this.#setState('loading')
    } else if (next === null) this.finish()
    else this.#play({ s: next, w: -1, offset: 0 })
  }

  /** Whether a page between this sentence and the next one is still being recognised. */
  #pendingBefore(next: number | null): boolean {
    const { pending, sentences } = this.#doc
    if (!pending) return false
    const here = sentences[this.#spot.s].words.at(-1)!.refs.at(-1)!.page
    const there = next === null ? Infinity : sentences[next].words[0].refs[0].page
    return pending.some((p) => p > here && p < there)
  }

  /** Words are never skipped: reading stops at the start of the clip that failed. */
  #fail(error: Error) {
    this.#halt()
    this.#loaded = null
    this.#seek = null
    this.#setState('paused')
    this.#emit('error', error)
  }

  /**
   * Browsers allow sound only from a click, and the voice needs longer than that. A moment of
   * silence, played inside the click, gets this element the permission to play later.
   */
  #unlock() {
    if (this.#unlocked) return
    this.#audio.src = this.#silence
    this.#audio.play().then(() => (this.#unlocked = true), () => {})
  }

  /** Makes the next sentences, and lets go of those far from here. */
  #lookAhead() {
    const ahead: number[] = []
    for (let s = this.#spoken(this.#spot.s + 1, 1); s !== null && ahead.length < LOOKAHEAD; s = this.#spoken(s + 1, 1)) ahead.push(s)
    const end = ahead.at(-1) ?? this.#spot.s
    this.#clips.ahead(ahead, (clip) => clip === this.#loaded || (clip.s >= this.#spot.s - KEEP_BEHIND && clip.s <= end))
  }

  #applyRate() {
    this.#audio.defaultPlaybackRate = this.#audio.playbackRate = this.#rate // a new sound starts at the default
  }

  #listen() {
    const audio = this.#audio
    const on = (type: string, fn: () => void) => audio.addEventListener(type, fn, { signal: this.#life.signal })
    on('ended', () => {
      if (this.#state === 'playing' && this.#loaded && audio.ended) this.#advance()
    })
    // Headphones that are unplugged, or another app: show what really happens.
    on('pause', () => {
      if (this.#state === 'playing' && this.#loaded && audio.paused && !audio.ended) this.pause()
    })
    on('play', () => {
      if (audio.paused) return
      if (this.#state === 'paused' && this.#loaded) {
        this.#setState('playing')
        this.#lookAhead()
      } else if (this.#state === 'paused' || this.#state === 'ended') {
        audio.pause()
        this.resume()
      }
    })
    on('error', () => {
      if (this.#loaded && audio.error) this.#fail(new Error('The sound could not be played'))
    })
    // Some browsers ignore a new position until they know how long the sound is.
    on('loadedmetadata', () => {
      if (!this.#loaded) return
      const at = this.#spot.offset - secsBefore(this.#doc, this.#spot)
      if (at > 0 && audio.currentTime < at - 0.1) audio.currentTime = at
    })
  }

  #showInSystem(title: string) {
    const media = (this.#media = (navigator as { mediaSession?: MediaSession }).mediaSession)
    if (!media) return
    media.metadata = new MediaMetadata({ title })
    const handlers: [MediaSessionAction, () => void][] = [
      ['play', () => this.resume()],
      ['pause', () => this.pause()],
      ['seekbackward', () => this.skip(-10)],
      ['seekforward', () => this.skip(10)],
      ['previoustrack', () => this.prevSentence()],
      ['nexttrack', () => this.nextSentence()],
    ]
    const set = (action: MediaSessionAction, handler: (() => void) | null) => {
      try {
        media.setActionHandler(action, handler)
      } catch {
        // This browser does not know the button.
      }
    }
    for (const [action, handler] of handlers) set(action, handler)
    this.#life.signal.addEventListener('abort', () => {
      media.metadata = null
      for (const [action] of handlers) set(action, null)
    })
  }
}
