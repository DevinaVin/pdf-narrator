import { expect, type Page } from '@playwright/test'
import { fixture, wordCentres } from './pdfs'

interface Spoken { text: string; voiceId: string }
export type Hooks = { __spoken?: Spoken[]; __synth?: Spoken[]; __reading?: string; __audio: HTMLAudioElement[]; __said: string[] }

export const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
export const play = (page: Page) => button(page, 'Play').click()
export const spoken = (page: Page) => page.evaluate(() => ((window as unknown as Hooks).__spoken ?? []).map((c) => c.text))
export const spokenWith = (page: Page) => page.evaluate(() => ((window as unknown as Hooks).__spoken ?? []).map((c) => c.voiceId))
export const reading = (page: Page) => page.evaluate(() => (window as unknown as Hooks).__reading)
export const markedWord = (page: Page) => page.evaluate(() => [...(CSS.highlights.get('reading-word') ?? [])].map((r) => (r as Range).toString()).join(''))
export const speed = (page: Page, value: string) => page.getByRole('slider', { name: 'Speed' }).fill(value)
/** Sound elements that are making sound right now. */
export const sounding = (page: Page) => page.evaluate(() => (window as unknown as Hooks).__audio.filter((a) => !a.paused && !a.ended && a.duration > 0.11).length)
export const audio = (page: Page) => page.evaluate(() => {
  const { currentTime, playbackRate, paused, preservesPitch } = (window as unknown as Hooks).__audio.at(-1)!
  return { currentTime, playbackRate, paused, preservesPitch }
})

export const FIRST = ['Biology notes cover how living things grow and change.', 'Cells are the basic unit of life, and every organism is made of one or more of them.']
const notesLineY = (n: number) => 792 * 0.08 + 40 + n * 18 - 4

/** Keeps every sound element the app makes, since they are never part of the page. Call before opening it. */
export const watchAudio = (page: Page) => page.addInitScript(() => {
  const w = window as unknown as Hooks
  w.__audio = []
  const Original = window.Audio
  window.Audio = function () {
    const a = new Original()
    w.__audio.push(a)
    return a
  } as unknown as typeof Audio
})

export async function openNotes(page: Page, query = '?engine=fake') {
  await page.goto(`./${query}`)
  await page.locator('input[type=file]').setInputFiles(fixture('notes.pdf'))
  await expect(page.getByTestId('page-0').locator('[data-item]').first()).toBeAttached()
}

/** Clicks a word of a line in notes.pdf. */
export async function clickWord(page: Page, n: number, line: number, text: string, word: string) {
  const { x } = (await wordCentres(text, 72, 12)).find((w) => w.word === word)!
  const sheet = page.getByTestId(`page-${n}`)
  await sheet.scrollIntoViewIfNeeded()
  await expect(sheet.locator('[data-item]').first()).toBeAttached()
  const scale = (await sheet.boundingBox())!.width / 612
  await sheet.click({ position: { x: x * scale, y: notesLineY(line) * scale } })
}

/** A device with two voices, which are never heard, a graphics card, and no way to reach the model. */
export async function openWithDevice(page: Page, voices = ['Samantha', 'Daniel'], late = false) {
  let answer: 'hang' | 'fail' = 'hang'
  const asked: string[] = []
  await page.context().route(/huggingface|hf\.co/, (route) => {
    asked.push(route.request().url())
    if (answer === 'fail') return route.abort()
  })
  await page.addInitScript(([names, late]) => {
    const w = window as unknown as Hooks
    w.__said = []
    let timer = 0
    const synth = {
      paused: false, pending: false, speaking: false,
      getVoices: () => (late && !(window as { __voices?: boolean }).__voices ? [] : names).map((name) => ({ name, voiceURI: name, lang: 'en-US', localService: !name.includes('Online'), default: false })),
      addEventListener() {}, removeEventListener() {}, resume() {},
      speak(u: { text: string; voice: { name: string }; onstart(): void; onend(): void }) {
        synth.speaking = true
        w.__said.push(`${u.voice.name}: ${u.text}`)
        timer = window.setTimeout(() => { synth.speaking = false; u.onend() }, 1500)
      },
      cancel() { clearTimeout(timer); synth.speaking = false },
    }
    Object.defineProperty(window, 'speechSynthesis', { value: synth })
    window.SpeechSynthesisUtterance = class { constructor(public text: string) {} } as unknown as typeof SpeechSynthesisUtterance
    Object.defineProperty(navigator, 'gpu', { value: { requestAdapter: async () => ({ info: { isFallbackAdapter: false } }) } })
  }, [voices, late] as const)
  await openNotes(page, '')
  return { asked, fail: () => (answer = 'fail') }
}
export const said = (page: Page) => page.evaluate(() => (window as unknown as Hooks).__said)

/** The model is already on the device, with the files of some voices, run by a worker that does what the test says. */
export async function savedModel(page: Page, voiceFiles = ['af_heart', 'bm_george']) {
  await page.addInitScript((voiceFiles) => {
    const w = window as unknown as { __loaded: () => void; __loads: number; __workMs: number }
    w.__loads = 0
    w.__workMs = 0
    const file = () => new Response('x', { headers: { 'content-length': '1' } })
    Object.defineProperty(window, 'caches', { value: { has: async () => true, open: async () => ({ match: async (url: string) => (!url.includes('/voices/') || voiceFiles.some((v) => url.endsWith(`/${v}.bin`)) ? file() : undefined) }) } })
    const Original = window.Worker
    window.Worker = function (url: string | URL, options?: WorkerOptions) {
      if (!String(url).includes('kokoro')) return new Original(url, options)
      w.__loads++
      const worker = {
        terminate() {},
        onmessage: (_: { data: unknown }) => {},
        async postMessage(m: { type: string; voiceId: string }) {
          if (m.type === 'load') w.__loaded = () => worker.onmessage({ data: { type: 'ready', voiceIds: ['af_heart', 'bm_george'] } })
          // Like kokoro-js, gets the file of a voice when it is first needed.
          if (m.type === 'speak' && !voiceFiles.includes(m.voiceId)) {
            try {
              await fetch(`https://huggingface.co/voices/${m.voiceId}.bin`)
              voiceFiles.push(m.voiceId)
            } catch (e) {
              return worker.onmessage({ data: { type: 'error', message: (e as Error).message } })
            }
          }
          // A tenth of a second of speech, which takes __workMs to make.
          if (m.type === 'speak') setTimeout(() => worker.onmessage({ data: { type: 'clip', samples: new Float32Array(2400), sampleRate: 24000 } }), w.__workMs)
        },
      }
      return worker
    } as unknown as typeof Worker
  }, voiceFiles)
}
export const finishLoading = (page: Page) => page.evaluate(() => (window as unknown as { __loaded: () => void }).__loaded())
