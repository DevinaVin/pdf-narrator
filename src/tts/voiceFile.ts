/** Every Kokoro voice is a table of this size. */
export const VOICE_BYTES = 522_240

/**
 * kokoro-js takes whatever it is sent for a voice, saves it and keeps using it, be it an error page. This lets only
 * whole voice files through, and says the same in all browsers when there is none (see `isNetwork` in player/problems.ts).
 */
export function checkVoiceFiles(fetch: typeof self.fetch): typeof self.fetch {
  return async (...args) => {
    if (!String(args[0]).includes('/voices/')) return fetch(...args)
    let why: string
    try {
      const response = await fetch(...args)
      const { status, headers } = response
      const body = await response.arrayBuffer()
      if (response.ok && body.byteLength === VOICE_BYTES) return new Response(body, { headers })
      why = `status ${status}, ${body.byteLength} bytes`
    } catch (e) {
      why = (e as Error).message
    }
    throw new Error(`the voice could not be downloaded (${why})`)
  }
}
