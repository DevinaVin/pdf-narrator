import { describe, expect, it, vi } from 'vitest'
import { isNetwork, voiceProblem } from '../../src/player/problems'
import { checkVoiceFiles, VOICE_BYTES } from '../../src/tts/voiceFile'

const URL = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/voices/af_heart.bin'
const broken = () => new Response(new ReadableStream({ start: (c) => c.error(new TypeError('Error in input stream')) }))

describe('checkVoiceFiles', () => {
  it('passes a whole voice file on', async () => {
    const fetch = checkVoiceFiles(async () => new Response(new Uint8Array(VOICE_BYTES), { headers: { etag: 'x' } }))
    const response = await fetch(URL)
    expect((await response.arrayBuffer()).byteLength).toBe(VOICE_BYTES)
    expect(response.headers.get('etag')).toBe('x')
  })

  it.each<[string, () => Promise<Response>]>([
    ['no connection', async () => { throw new TypeError('Load failed') }],
    ['a browser with its own words for that', async () => { throw new TypeError('The operation could not be completed') }],
    ['an error page', async () => new Response('Not found', { status: 404 })],
    ['a server in trouble', async () => new Response('', { status: 503 })],
    ['a connection lost half way', async () => broken()],
    ['a sign-in page in its place', async () => new Response('<html>Welcome to our wifi</html>')],
  ])('rejects before kokoro-js can keep it, in words that are recognised: %s', async (_, fetch) => {
    const error: Error = await checkVoiceFiles(fetch)(URL).then(() => { throw new Error('passed') }, (e) => e)
    // What the engine makes of it.
    const seen = new Error(`The natural voice could not read this text: ${error.message}`)
    expect(isNetwork(seen)).toBe(true)
    expect(voiceProblem(seen, true)).toContain("couldn't be reached")
  })

  it('leaves everything else alone', async () => {
    const response = new Response('no', { status: 500 })
    const fetch = vi.fn(async () => response)
    expect(await checkVoiceFiles(fetch)('https://huggingface.co/model.onnx', { method: 'HEAD' })).toBe(response)
    expect(fetch).toHaveBeenCalledWith('https://huggingface.co/model.onnx', { method: 'HEAD' })
  })
})
