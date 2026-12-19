export interface Voice {
  /** Stable between visits: the Kokoro voice name, or the browser's `voiceURI`. */
  id: string
  label: string
  engine: 'kokoro' | 'system'
  /** The text is sent to the voice's maker to be spoken. */
  online: boolean
}

export interface Clip {
  samples: Float32Array
  sampleRate: number
  /** There was nothing to pronounce, so this is only a short silence. */
  silent?: boolean
}

/**
 * `buffer` engines return sound to be played or exported, `live` engines speak it themselves.
 * Both reject with an AbortError as soon as `signal` is aborted.
 */
export type VoiceEngine =
  | {
      kind: 'buffer'
      voices(): Voice[]
      /** After a crash, a model that is no longer on the device is downloaded again only if `agreed`. */
      ready(agreed?: boolean): Promise<void>
      /** Adds a listener for how much is downloaded, from 0 to 1. A retry starts again from 0. */
      onProgress(cb: (frac: number) => void): void
      /** Text with nothing to pronounce, such as "…", gives a short silence. */
      synthesize(text: string, voiceId: string, signal: AbortSignal): Promise<Clip>
    }
  | {
      kind: 'live'
      voices(): Voice[]
      /**
       * Resolves when all of `text` has been spoken. Text with nothing to pronounce resolves at once.
       * The device has one voice at a time, so a new call replaces one that is still going: the old
       * one rejects with an AbortError, and aborting it later does not touch the new one.
       */
      speak(text: string, voiceId: string, rate: number, signal: AbortSignal): Promise<void>
    }

export type BufferEngine = Extract<VoiceEngine, { kind: 'buffer' }>
export type LiveEngine = Extract<VoiceEngine, { kind: 'live' }>
