import { abortError } from './abort'
import type { LiveEngine } from './types'
import { splitForVoice, systemVoices } from './voices'

export type SystemEngine = LiveEngine & {
  /** Resolves once the browser has its voices, or after a few seconds if it has none. */
  ready(): Promise<void>
  /** Calls back when the list of voices changes. Returns a function that stops it. */
  onVoicesChanged(cb: () => void): () => void
}

const TICK = 500 // ms between checks on the browser
const QUIET_TICKS = 6 // checks in a row without speech, after which it is over
const VOICES_WAIT = 3000

// Chrome forgets to fire `end` when the utterance has been garbage-collected.
const speaking = new Set<SpeechSynthesisUtterance>()

/** The call that has the device's only voice. */
let current: AbortController | null = null

/** The device's own voices, spoken by the browser. */
export function createSystemEngine(): SystemEngine {
  const synth = globalThis.speechSynthesis as SpeechSynthesis | undefined
  const list = () => synth?.getVoices() ?? []

  return {
    kind: 'live',
    voices: () => systemVoices(list()),
    async ready() {
      // Not every browser announces its voices, so look for them.
      for (let waited = 0; synth && !list().length && waited < VOICES_WAIT; waited += 100) {
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    },
    onVoicesChanged(cb) {
      synth?.addEventListener?.('voiceschanged', cb)
      return () => synth?.removeEventListener?.('voiceschanged', cb)
    },
    async speak(text, voiceId, rate, signal) {
      if (signal.aborted) throw abortError()
      current?.abort()
      const mine = (current = new AbortController())
      const stop = () => mine.abort()
      signal.addEventListener('abort', stop, { once: true })
      try {
        await speakAll(text, voiceId, rate, mine.signal)
      } finally {
        signal.removeEventListener('abort', stop)
        if (current === mine) current = null
      }
    },
  }

  async function speakAll(text: string, voiceId: string, rate: number, signal: AbortSignal) {
    const voice = list().find((v) => v.voiceURI === voiceId && /^en/i.test(v.lang))
    // Falling back to another voice could send the text to an online one.
    if (!synth || !voice) throw new Error('This voice is not available on this device')
    const speed = Math.min(10, Math.max(0.1, Number.isNaN(rate) ? 1 : rate))
    // Chrome cuts some voices off after 15 seconds: about 200 characters at normal speed.
    for (const piece of splitForVoice(text, Math.round(160 * Math.min(1, speed)))) {
      if (signal.aborted) throw abortError()
      if (!/[\p{L}\p{N}\p{S}%&@#]/u.test(piece)) continue
      const utterance = new SpeechSynthesisUtterance(piece)
      utterance.voice = voice
      utterance.lang = voice.lang
      utterance.rate = speed
      await speakOne(synth, utterance, signal)
    }
  }
}

function speakOne(synth: SpeechSynthesis, utterance: SpeechSynthesisUtterance, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let started = false
    let quiet = 0
    // Far longer than any speech takes: half a second for each character.
    let patience = 10_000 + (utterance.text.length * 500) / utterance.rate

    const finish = (error?: Error) => {
      clearInterval(timer)
      signal.removeEventListener('abort', onAbort)
      speaking.delete(utterance)
      if (error) reject(error)
      else resolve()
    }
    const onAbort = () => {
      finish(abortError()) // first, because cancelling makes the browser report an error
      synth.cancel()
    }
    // Some browsers never say that speech has ended.
    const timer = setInterval(() => {
      if (synth.paused) return
      quiet = synth.speaking || synth.pending ? 0 : quiet + 1
      patience -= TICK
      if (quiet < QUIET_TICKS && patience > 0) return
      finish(started ? undefined : new Error("The device's voice did not start"))
      synth.cancel()
    }, TICK)

    utterance.onstart = () => (started = true)
    utterance.onend = () => finish()
    utterance.onerror = (e) => finish(new Error(`The device's voice failed: ${e.error}`))
    signal.addEventListener('abort', onAbort, { once: true })
    speaking.add(utterance)
    synth.resume() // left paused, by this page or another, it would wait for ever
    synth.speak(utterance)
  })
}
