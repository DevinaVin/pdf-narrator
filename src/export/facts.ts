import { KOKORO_VOICES } from '../tts/voices'
import type { KokoroMode } from '../tts/kokoroModel'
import type { Voice } from '../tts/types'
import type { ListeningState, Settings } from '../player/listening'

/** The name of the PDF, without what Windows, macOS or Android do not allow in a file name. */
export function fileNameFor(pdfName: string): string {
  const name = pdfName.replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|\p{Cc}]/gu, '_').replace(/^[. ]+|[. ]+$/g, '')
  return `${name || 'document'}.mp3`
}

/** Device voices give no sound that could be saved. */
export function exportVoice({ prefer, naturalId }: Pick<Settings, 'prefer' | 'naturalId'>): Voice {
  return (prefer === 'natural' && KOKORO_VOICES.find((v) => v.id === naturalId)) || KOKORO_VOICES[0]
}

/** Whether the model is on this device, being downloaded for listening already, or may be downloaded only after asking. */
export type ModelPlace = 'here' | 'coming' | 'missing'

export function modelPlace({ mode, cached }: { mode: KokoroMode; cached: boolean }, natural: ListeningState['natural']): ModelPlace {
  if (mode === 'webgpu' && natural === 'downloading') return 'coming'
  if (mode === 'webgpu' && (natural === 'starting' || natural === 'ready')) return 'here'
  return cached ? 'here' : 'missing'
}

/** Seconds of work to expect per second of speech, before anything was exported. */
export function makingTime(mode: KokoroMode, { factor, slow }: { factor: number | null; slow: boolean }): number {
  if (mode === 'wasm') return 3 // 1.1 on a very fast laptop
  return factor ?? (slow ? 2 : 0.5) // above 0.6 counts as slow
}

export const KBPS = 64
/** The size of an MP3. */
export const megabytes = (secs: number) => (secs * KBPS) / 8 / 1000

export const fileSize = (mb: number) => (mb < 1 ? 'less than 1 MB' : `about ${mb < 20 ? Math.round(mb) : Math.round(mb / 10) * 10} MB`)

export function timeText(secs: number): string {
  const minutes = secs / 60
  if (minutes < 1) return 'less than a minute'
  if (minutes < 1.5) return 'about 1 minute'
  if (minutes < 20) return `about ${Math.round(minutes)} minutes`
  if (minutes < 57.5) return `about ${Math.round(minutes / 5) * 5} minutes`
  const hours = Math.round(minutes / 30) / 2
  return `about ${hours} ${hours === 1 ? 'hour' : 'hours'}`
}
