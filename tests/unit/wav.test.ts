import { expect, it } from 'vitest'
import { toWav } from '../../src/audio/wav'

const read = async (blob: Blob) => new DataView(await blob.arrayBuffer())

it('writes one second of 16-bit mono PCM with a WAV header', async () => {
  const blob = toWav({ samples: new Float32Array(24000), sampleRate: 24000 })
  expect(blob.size).toBe(44 + 48000)
  expect(blob.type).toBe('audio/wav')
  const view = await read(blob)
  const tag = (at: number) => String.fromCharCode(...new Uint8Array(view.buffer, at, 4))
  expect([tag(0), tag(8), tag(12), tag(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data'])
  expect(view.getUint32(4, true)).toBe(36 + 48000)
  expect(view.getUint16(22, true)).toBe(1) // channels
  expect(view.getUint32(24, true)).toBe(24000)
  expect(view.getUint32(28, true)).toBe(48000) // bytes per second
  expect(view.getUint32(40, true)).toBe(48000)
})

it('clamps samples that are too loud instead of wrapping them round', async () => {
  const view = await read(toWav({ samples: new Float32Array([0, 1, -1, 1.5, -1.5]), sampleRate: 24000 }))
  expect([0, 1, 2, 3, 4].map((i) => view.getInt16(44 + i * 2, true))).toEqual([0, 32767, -32768, 32767, -32768])
})
