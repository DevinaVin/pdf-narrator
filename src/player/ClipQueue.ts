import { toWav } from '../audio/wav'
import type { DocText, Position } from '../text/types'
import { abortError } from '../tts/abort'
import type { BufferEngine } from '../tts/types'
import { pauseAfter, secsBefore, textFrom } from './timeline'

/** The sound of a sentence, or of its end from word `w` on. */
export interface Clip {
  s: number
  /** -1 for the whole sentence. */
  w: number
  text: string
  voiceId: string
  /** Resolves when `sound` is there. Rejects when it could not be made, or is no longer wanted. */
  done: Promise<void>
  sound?: { url: string; secs: number }
}

interface Job extends Clip {
  key: string
  stop: AbortController
  resolve(): void
  reject(e: Error): void
}

/**
 * Makes and keeps the sound of sentences in one voice. Asks the engine for one clip at a time: an
 * engine works through its requests in order, so what it has not been asked for cannot be in the way.
 */
export class ClipQueue {
  /** Lengths of the whole sentences made in this voice, with their pause. */
  durations = new Map<number, number>()
  #doc: DocText
  #voice: { engine: BufferEngine; id: string } | null = null
  #clips = new Map<string, Job>()
  #running: Job | null = null
  #waiting: Job[] = []

  constructor(doc: DocText) {
    this.#doc = doc
  }

  /** Forgets everything in the voice before, except a clip that is still playing. Null for a voice that makes no clips. */
  setVoice(voice: { engine: BufferEngine; id: string } | null, playing: Clip | null = null) {
    this.#voice = voice
    this.durations.clear() // another voice takes another time
    this.#dropAll((clip) => clip !== playing)
  }

  /** Goes on with another text of the same file. `move` finds a place in it; what is spoken differently there is let go. */
  setDoc(doc: DocText, move: (p: Position) => Position | null) {
    const before = this.#doc
    const same = (p: Position) => {
      const to = move(p)
      return to && textFrom(doc, to) === textFrom(before, p) ? to : null
    }
    const durations = new Map<number, number>()
    for (const [s, secs] of this.durations) {
      const to = same({ s, w: -1 })
      if (to && to.w < 0) durations.set(to.s, secs)
    }
    this.durations = durations
    const kept = new Map<string, Job>()
    for (const clip of [...this.#clips.values()]) {
      const to = same(clip)
      if (!to) {
        this.#drop(clip, abortError())
        continue
      }
      clip.s = to.s
      clip.w = to.w > 0 && secsBefore(doc, to) > 0 ? to.w : -1
      clip.key = `${clip.voiceId} ${clip.s}:${clip.w}`
      kept.set(clip.key, clip)
    }
    this.#clips = kept
    this.#doc = doc
    this.#next()
  }

  /** The clip for a position. If it is not there yet it goes before anything else, and whatever else is not finished is given up. */
  now(p: Position): Clip {
    const clip = this.#clip(p)
    if (clip.sound) return clip
    this.#dropAll((c) => c !== clip && !c.sound)
    this.#waiting = clip === this.#running ? [] : [clip]
    this.#next()
    return clip
  }

  /** Makes these sentences next, in this order, and lets go of all other clips that `keep` does not want. */
  ahead(sentences: number[], keep: (clip: Clip) => boolean) {
    const wanted = this.#voice ? sentences.map((s) => this.#clip({ s, w: -1 })) : []
    this.#dropAll((c) => !wanted.includes(c) && (!keep(c) || this.#waiting.includes(c)))
    this.#waiting = wanted.filter((c) => !c.sound && c !== this.#running)
    this.#next()
  }

  /** Begins nothing new. What the engine is working on is finished and kept. */
  hold() {
    this.#dropAll((c) => this.#waiting.includes(c))
  }

  clear() {
    this.#dropAll(() => true)
  }

  #clip(p: Position): Job {
    const { id: voiceId } = this.#voice!
    const w = p.w > 0 && secsBefore(this.#doc, p) > 0 ? p.w : -1 // from the first word on is the whole sentence
    const key = `${voiceId} ${p.s}:${w}`
    let clip = this.#clips.get(key)
    if (!clip) {
      let settle!: Pick<Job, 'resolve' | 'reject'>
      const done = new Promise<void>((resolve, reject) => (settle = { resolve, reject }))
      done.catch(() => {}) // not every clip has someone waiting for it
      clip = { s: p.s, w, text: textFrom(this.#doc, p), voiceId, key, done, stop: new AbortController(), ...settle }
      this.#clips.set(key, clip)
    }
    return clip
  }

  #next() {
    if (this.#running) return
    const clip = this.#waiting.shift()
    if (!clip) return
    this.#running = clip
    this.#voice!.engine.synthesize(clip.text, clip.voiceId, clip.stop.signal).then(
      ({ samples, sampleRate }) => {
        if (clip.stop.signal.aborted) return
        const all = new Float32Array(samples.length + Math.round(pauseAfter(this.#doc.sentences[clip.s]) * sampleRate))
        all.set(samples)
        const secs = all.length / sampleRate
        clip.sound = { url: URL.createObjectURL(toWav({ samples: all, sampleRate })), secs }
        if (clip.w < 0) this.durations.set(clip.s, secs)
        clip.resolve()
      },
      (e) => {
        if (!clip.stop.signal.aborted) this.#drop(clip, e) // so that it is tried again when its turn comes
      },
    ).then(() => {
      if (this.#running === clip) this.#running = null
      this.#next()
    })
  }

  #dropAll(unwanted: (clip: Job) => boolean) {
    for (const clip of [...this.#clips.values()].filter(unwanted)) this.#drop(clip, abortError())
  }

  #drop(clip: Job, why: Error) {
    this.#clips.delete(clip.key)
    this.#waiting = this.#waiting.filter((c) => c !== clip)
    clip.stop.abort()
    if (clip.sound) URL.revokeObjectURL(clip.sound.url)
    clip.reject(why)
    if (this.#running === clip) this.#running = null
  }
}
