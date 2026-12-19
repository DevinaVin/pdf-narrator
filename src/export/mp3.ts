import { Mp3Encoder } from '@breezystack/lamejs'
import { toInt16 } from '../audio/wav'
import { KBPS } from './facts'

/** Samples the encoder wants at a time. Anything else in the middle would leave a gap. */
const BLOCK = 1152

/** Makes an MP3 (mono, 64 kbps) from sound that comes in pieces of any length. Keeps only the finished bytes. */
export class Mp3Stream {
  #encoder: Mp3Encoder
  #block = new Int16Array(BLOCK)
  #filled = 0
  /** Finished bytes, put away as blobs of `packAt` bytes, which the browser may keep out of memory. */
  #packed: Blob[] = []
  #bytes: Uint8Array<ArrayBuffer>[] = []
  #size = 0
  #packAt: number

  constructor(sampleRate: number, packAt = 1 << 20) {
    this.#encoder = new Mp3Encoder(1, sampleRate, KBPS)
    this.#packAt = packAt
  }

  add(samples: Float32Array) {
    for (const sample of samples) {
      this.#block[this.#filled++] = toInt16(sample)
      if (this.#filled === BLOCK) this.#encode()
    }
  }

  finish(): Blob {
    if (this.#filled) this.#encode()
    this.#keep(this.#encoder.flush())
    this.#pack()
    return new Blob(this.#packed, { type: 'audio/mpeg' })
  }

  #encode() {
    this.#keep(this.#encoder.encodeBuffer(this.#block.subarray(0, this.#filled)))
    this.#filled = 0
  }

  #keep(bytes: Uint8Array) {
    if (!bytes.length) return
    this.#bytes.push(new Uint8Array(bytes)) // a copy, without the rest of the encoder's buffer
    this.#size += bytes.length
    if (this.#size >= this.#packAt) this.#pack()
  }

  #pack() {
    this.#packed.push(new Blob(this.#bytes))
    this.#bytes = []
    this.#size = 0
  }
}

export function encodeMp3(chunks: Float32Array[], sampleRate: number): Blob {
  const mp3 = new Mp3Stream(sampleRate)
  for (const chunk of chunks) mp3.add(chunk)
  return mp3.finish()
}
