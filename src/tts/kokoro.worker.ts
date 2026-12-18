// Runs the Kokoro voice model. Only this file may import kokoro-js, so that the model runner
// stays out of the app's main bundle. kokoroEngine.ts sends one request at a time.
import { env as models } from '@huggingface/transformers'
import { env, KokoroTTS } from 'kokoro-js'
import { KOKORO_MODEL, type FromWorker, type ToWorker } from './kokoroModel'
import { hasEndlessWord, isPronounceable, SAMPLE_RATE, speakText, TooLongError } from './speech'

const MAX_TOKENS = 512 // 510 sounds, and a marker at each end

class NothingToSayError extends Error {}

const post = (message: FromWorker, transfer: Transferable[] = []) => self.postMessage(message, { transfer })

// The app serves these itself (see vite.config.ts). The default is a public CDN.
env.wasmPaths = new URL(`${import.meta.env.BASE_URL}ort/`, location.href).href

// kokoro-js would save an error page as if it were the voice, and keep using it.
const originalFetch = self.fetch
self.fetch = async (...args) => {
  const response = await originalFetch(...args)
  if (!response.ok && String(args[0]).includes('/voices/')) throw new Error(`the voice could not be downloaded (${response.status})`)
  return response
}

let tts: KokoroTTS
let cancelled = false

async function load(mode: keyof typeof KOKORO_MODEL) {
  const { repo, dtype } = KOKORO_MODEL[mode]
  tts = await KokoroTTS.from_pretrained(repo, {
    dtype,
    device: mode,
    progress_callback: (p) => {
      if (p.status === 'progress') post({ type: 'progress', file: p.file, loaded: p.loaded, total: p.total })
    },
  })
  refuseBadInput(tts)
  if (mode === 'webgpu') {
    const device = await models.backends.onnx.webgpu!.device as GPUDevice
    void device.lost.then((info) => post({ type: 'crashed', message: `the graphics device was lost. ${info.message}` }))
  }
  post({ type: 'ready', voiceIds: Object.keys(tts.voices) })
}

/**
 * Left alone, long text and endless words are cut off silently, and the model mumbles when there is
 * nothing to pronounce. Checking here uses the very sounds that kokoro-js is about to speak.
 */
function refuseBadInput(tts: KokoroTTS) {
  const tokenize = tts.tokenizer
  const checked = (phonemes: string) => {
    if (!isPronounceable(phonemes)) throw new NothingToSayError()
    if (hasEndlessWord(phonemes)) throw new TooLongError()
    const tokens = tokenize(phonemes, { truncation: false })
    if (tokens.input_ids.dims.at(-1) > MAX_TOKENS) throw new TooLongError()
    return tokens
  }
  tts.tokenizer = checked as unknown as typeof tokenize
}

async function speak(text: string, voice: string) {
  const samples = await speakText(
    text,
    async (piece) => {
      await new Promise((resolve) => setTimeout(resolve)) // lets a cancel message in
      if (cancelled) return null
      try {
        return (await tts.generate(piece, { voice: voice as 'af_heart' })).audio as Float32Array
      } catch (e) {
        if (e instanceof NothingToSayError) return null
        throw e
      }
    },
    () => cancelled,
  )
  post({ type: 'clip', samples, sampleRate: SAMPLE_RATE }, [samples.buffer as ArrayBuffer])
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))

self.onmessage = ({ data }: MessageEvent<ToWorker>) => {
  if (data.type === 'cancel') {
    cancelled = true
  } else if (data.type === 'load') {
    load(data.mode).catch((e) => post({ type: 'failed', message: messageOf(e) }))
  } else {
    cancelled = false
    speak(data.text, data.voiceId).catch((e) =>
      // After a WebAssembly trap the runtime cannot be used again.
      post({ type: e instanceof WebAssembly.RuntimeError ? 'crashed' : 'error', message: messageOf(e) }),
    )
  }
}
