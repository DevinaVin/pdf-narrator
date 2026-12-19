// What the Kokoro engine and its worker agree on.

/** `webgpu` is fast enough to listen live. `wasm` runs anywhere, slower than speech. */
export type KokoroMode = 'webgpu' | 'wasm'

/** Size of the one-time download, in megabytes. */
export const MODEL_MB: Record<KokoroMode, number> = { webgpu: 326, wasm: 92 }
/** Size of the file of one voice, which is needed as well. */
export const VOICE_MB = 0.5

const repo = 'onnx-community/Kokoro-82M-v1.0-ONNX'

// fp16 would be smaller on WebGPU, but its sound was badly off.
export const KOKORO_MODEL = {
  webgpu: { repo, dtype: 'fp32', file: 'onnx/model.onnx' },
  wasm: { repo, dtype: 'q8', file: 'onnx/model_quantized.onnx' },
} as const

export type ToWorker =
  | { type: 'load'; mode: KokoroMode }
  | { type: 'speak'; text: string; voiceId: string }
  | { type: 'cancel' }

export type FromWorker =
  | { type: 'progress'; file: string; loaded: number; total: number }
  | { type: 'ready'; voiceIds: string[] }
  | { type: 'failed'; message: string }
  | { type: 'clip'; samples: Float32Array; sampleRate: number; silent: boolean }
  | { type: 'error'; message: string }
  | { type: 'crashed'; message: string }
