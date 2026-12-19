import type { Clip } from '../tts/types'

/** One sample as a 16-bit number. */
export function toInt16(sample: number): number {
  const s = Math.max(-1, Math.min(1, sample))
  return s < 0 ? s * 0x8000 : s * 0x7fff
}

/** Packs a clip as a 16-bit mono WAV file. */
export function toWav({ samples, sampleRate }: Clip): Blob {
  const bytes = samples.length * 2
  const view = new DataView(new ArrayBuffer(44 + bytes))
  const tag = (at: number, text: string) => [...text].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)))
  tag(0, 'RIFF')
  view.setUint32(4, 36 + bytes, true)
  tag(8, 'WAVEfmt ')
  view.setUint32(16, 16, true) // size of the format block
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // bytes per second
  view.setUint16(32, 2, true) // bytes per sample
  view.setUint16(34, 16, true) // bits per sample
  tag(36, 'data')
  view.setUint32(40, bytes, true)
  samples.forEach((sample, i) => view.setInt16(44 + i * 2, toInt16(sample), true))
  return new Blob([view.buffer], { type: 'audio/wav' })
}
