import { expect, test, type Page } from '@playwright/test'
import { asFile, fixture, longPdf, wordCentres } from './pdfs'

interface Spoken { text: string; voiceId: string }
type Hooks = { __spoken?: Spoken[]; __synth?: Spoken[]; __reading?: string; __audio: HTMLAudioElement[]; __said: string[] }

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
const play = (page: Page) => button(page, 'Play').click()
const spoken = (page: Page) => page.evaluate(() => ((window as unknown as Hooks).__spoken ?? []).map((c) => c.text))
const spokenWith = (page: Page) => page.evaluate(() => ((window as unknown as Hooks).__spoken ?? []).map((c) => c.voiceId))
const reading = (page: Page) => page.evaluate(() => (window as unknown as Hooks).__reading)
const markedWord = (page: Page) => page.evaluate(() => [...(CSS.highlights.get('reading-word') ?? [])].map((r) => (r as Range).toString()).join(''))
const speed = (page: Page, value: string) => page.getByRole('slider', { name: 'Speed' }).fill(value)
/** Sound elements that are making sound right now. */
const sounding = (page: Page) => page.evaluate(() => (window as unknown as Hooks).__audio.filter((a) => !a.paused && !a.ended && a.duration > 0.11).length)
const audio = (page: Page) => page.evaluate(() => {
  const { currentTime, playbackRate, paused, preservesPitch } = (window as unknown as Hooks).__audio.at(-1)!
  return { currentTime, playbackRate, paused, preservesPitch }
})

const FIRST = ['Biology notes cover how living things grow and change.', 'Cells are the basic unit of life, and every organism is made of one or more of them.']
const notesLineY = (n: number) => 792 * 0.08 + 40 + n * 18 - 4

/** Keeps every sound element the app makes, since they are never part of the page. */
test.beforeEach(({ page }) => page.addInitScript(() => {
  const w = window as unknown as Hooks
  w.__audio = []
  const Original = window.Audio
  window.Audio = function () {
    const a = new Original()
    w.__audio.push(a)
    return a
  } as unknown as typeof Audio
}))

async function openNotes(page: Page, query = '?engine=fake') {
  await page.goto(`./${query}`)
  await page.locator('input[type=file]').setInputFiles(fixture('notes.pdf'))
  await expect(page.getByTestId('page-0').locator('[data-item]').first()).toBeAttached()
}

/** Clicks a word of a line in notes.pdf. */
async function clickWord(page: Page, n: number, line: number, text: string, word: string) {
  const { x } = (await wordCentres(text, 72, 12)).find((w) => w.word === word)!
  const sheet = page.getByTestId(`page-${n}`)
  await sheet.scrollIntoViewIfNeeded()
  await expect(sheet.locator('[data-item]').first()).toBeAttached()
  const scale = (await sheet.boundingBox())!.width / 612
  await sheet.click({ position: { x: x * scale, y: notesLineY(line) * scale } })
}

test('reads from the clicked word, then goes on, without jumping back a page', async ({ page }) => {
  await openNotes(page)
  await page.getByTestId('page-1').evaluate((el) => el.scrollIntoView({ behavior: 'instant' }))
  const before = await page.evaluate(() => scrollY)
  await clickWord(page, 1, 0, 'divides fast.', 'divides')
  expect(await markedWord(page)).toBe('divides')
  await expect.poll(() => spoken(page)).toEqual(['divides fast.'])
  expect(await page.evaluate(() => scrollY)).toBe(before)
  await expect.poll(() => spoken(page)).toEqual(['divides fast.', 'When conditions are good, it can split in under an hour.'])
  expect(await reading(page)).toContain('When conditions')
  expect(await markedWord(page)).toBe('') // only the clicked sentence has a marked word
  expect(await page.evaluate(() => scrollY)).toBeGreaterThanOrEqual(before)
})

test('opening a document is silent, and play starts at the first sentence', async ({ page }) => {
  await openNotes(page)
  expect(await spoken(page)).toEqual([])
  expect(await page.evaluate(() => (window as unknown as Hooks).__synth)).toBeUndefined()
  await play(page)
  await expect.poll(() => spoken(page)).toEqual([FIRST[0]])
  await expect(button(page, 'Pause')).toBeVisible()
  await expect(page.getByText('Reading', { exact: true })).toBeAttached()
})

test('a speed change applies to the clip that is playing, which does not start again', async ({ page }) => {
  await openNotes(page)
  await play(page)
  await expect.poll(async () => (await audio(page)).currentTime).toBeGreaterThan(0.2)
  await speed(page, '1.5')
  await expect(page.getByText('1.5×')).toBeVisible()
  expect(await audio(page)).toMatchObject({ playbackRate: 1.5, preservesPitch: true, paused: false })
  await expect.poll(() => spoken(page)).toEqual(FIRST)
  expect((await audio(page)).playbackRate).toBe(1.5)
})

test('a voice change applies from the next sentence, with nothing said twice', async ({ page }) => {
  await openNotes(page)
  await speed(page, '2')
  await play(page)
  await expect.poll(() => spoken(page)).toHaveLength(1)
  await button(page, /^Voice/).click()
  await page.getByRole('radio', { name: /^George/ }).click()
  await expect.poll(() => spoken(page)).toEqual(FIRST)
  expect(await spokenWith(page)).toEqual(['af_heart', 'bm_george'])
  expect(await sounding(page)).toBe(1)
})

test('pauses and goes on in the middle of a sentence', async ({ page }) => {
  await openNotes(page)
  await play(page)
  await expect.poll(async () => (await audio(page)).currentTime).toBeGreaterThan(0.3)
  await button(page, 'Pause').click()
  const { currentTime, paused } = await audio(page)
  expect(paused).toBe(true)
  await play(page)
  await expect.poll(async () => (await audio(page)).currentTime).toBeGreaterThan(currentTime)
  expect(await spoken(page)).toHaveLength(1)
})

test('skips: 10 s back stays at the start, quick skips play only the last target', async ({ page }) => {
  await openNotes(page)
  await play(page)
  await expect.poll(() => spoken(page)).toHaveLength(1)
  await button(page, 'Back 10 seconds').click()
  expect(await reading(page)).toBe(FIRST[0])
  await button(page, 'Forward 10 seconds').evaluate((b) => {
    for (let i = 0; i < 3; i++) (b as HTMLButtonElement).click()
  })
  const target = await reading(page)
  expect(target).not.toBe(FIRST[0])
  await expect.poll(async () => (await spoken(page)).at(-1)).toBe(target)
  expect((await spoken(page)).filter((t) => t !== FIRST[0])).toEqual([target])
  expect(await sounding(page)).toBe(1)
})

test('stops at the end, and play starts again from the beginning', async ({ page }) => {
  await openNotes(page)
  await speed(page, '2')
  await clickWord(page, 2, 1, 'surprisingly well organised.', 'organised.')
  await expect(page.getByText('End of the document')).toBeAttached()
  await play(page)
  await expect.poll(() => spoken(page)).toEqual(['organised.', FIRST[0]])
})

test('opening another document stops the sound at once and forgets the old place', async ({ page }) => {
  await openNotes(page)
  await clickWord(page, 1, 1, 'When conditions are good, it can split in', 'good,')
  await expect.poll(() => sounding(page)).toBe(1)
  const bytes = await longPdf(2)
  await page.evaluate(() => {
    // Holds the second file back, to see what happens while it is opening.
    const original = File.prototype.arrayBuffer
    File.prototype.arrayBuffer = async function () {
      await new Promise((r) => ((window as unknown as { __release: (v: unknown) => void }).__release = r))
      return original.call(this)
    }
  })
  await page.locator('input[type=file]').setInputFiles(asFile('long.pdf', bytes))
  await expect(page.getByText('Opening long.pdf')).toBeVisible()
  expect(await sounding(page)).toBe(0)
  await page.evaluate(() => (window as unknown as { __release: (v?: unknown) => void }).__release())
  await expect(page.locator('[data-testid^=page-]')).toHaveCount(2)
  await expect(button(page, 'Play')).toBeVisible()
  expect(await reading(page)).toBeUndefined()
  const before = (await spoken(page)).length
  await play(page)
  await expect.poll(async () => (await spoken(page)).slice(before)).toEqual(['Sheet 1 talks about cells.'])
  expect(await sounding(page)).toBe(1)
})

test('keeps reading in a hidden tab, where timers and animation frames stall', async ({ page }) => {
  await openNotes(page)
  await speed(page, '2')
  await play(page)
  await expect.poll(() => spoken(page)).toHaveLength(1)
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden' })
    Object.defineProperty(document, 'hidden', { value: true })
    document.dispatchEvent(new Event('visibilitychange'))
    window.requestAnimationFrame = () => 0
    const original = window.setTimeout
    // Chrome wakes hidden pages once a minute. The fake voice alone may keep its 10 ms.
    window.setTimeout = ((fn: () => void, ms = 0) => original(fn, ms === 10 ? 10 : 60_000)) as typeof setTimeout
  })
  await expect.poll(() => spoken(page), { timeout: 15_000 }).toHaveLength(4)
})

test('keys drive the player, except inside controls or with a modifier', async ({ page }) => {
  await openNotes(page)
  await page.keyboard.press('Space')
  await expect(button(page, 'Pause')).toBeVisible()
  await page.keyboard.press('Space')
  await expect(button(page, 'Play')).toBeVisible()
  expect(await page.evaluate(() => scrollY)).toBe(0)

  await page.keyboard.press('ArrowRight')
  await expect.poll(() => reading(page)).not.toBe(FIRST[0])
  await page.keyboard.press('ArrowLeft')
  await expect.poll(() => reading(page)).toBe(FIRST[0])
  for (const keys of ['Shift+ArrowRight', 'Alt+ArrowRight', 'Meta+ArrowRight', 'Control+ArrowRight']) await page.keyboard.press(keys)
  expect(await reading(page)).toBe(FIRST[0])
  await expect(button(page, 'Play')).toBeVisible()

  const slider = page.getByRole('slider', { name: 'Speed' })
  await slider.focus()
  await page.keyboard.press('ArrowRight')
  await expect(slider).toHaveValue('1.1')
  expect(await reading(page)).toBe(FIRST[0])

  await button(page, 'Play').focus()
  await page.keyboard.press('Space') // once, not once for the button and once for the page
  await expect(button(page, 'Pause')).toBeVisible()
  await page.keyboard.press('Space')

  await button(page, /^Voice/).click()
  await page.keyboard.press('ArrowDown') // moves in the list
  await expect(page.getByRole('radio', { name: /^Bella/ })).toBeChecked()
  expect(await reading(page)).toBe(FIRST[0])
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(button(page, /^Voice/)).toBeFocused()
})

test('Space still plays and pauses after the speed slider was used', async ({ page }) => {
  await openNotes(page)
  const slider = page.getByRole('slider', { name: 'Speed' })
  await slider.click() // the mouse leaves the focus there
  await slider.press('ArrowRight')
  const value = await slider.inputValue()
  await expect(slider).toBeFocused()
  const y = await page.evaluate(() => scrollY)
  await page.keyboard.press('Space')
  await expect(button(page, 'Pause')).toBeVisible()
  await expect(page.getByText('Reading', { exact: true })).toBeAttached()
  await page.keyboard.press('Space')
  await expect(button(page, 'Play')).toBeVisible()
  await page.keyboard.press('ArrowRight')
  expect(await slider.inputValue()).not.toBe(value)
  expect(await reading(page)).toBe(FIRST[0])
  expect(await page.evaluate(() => scrollY)).toBe(y)
})

test('opening a file silences a voice preview at once', async ({ page }) => {
  await openNotes(page)
  await button(page, /^Voice/).click()
  await button(page, /^Preview Emma/).click()
  await expect.poll(() => sounding(page)).toBe(1)
  await page.evaluate(() => {
    File.prototype.arrayBuffer = () => new Promise(() => {}) // stays in the state of opening
    const dt = new DataTransfer()
    dt.items.add(new File(['x'], 'next.pdf', { type: 'application/pdf' }))
    document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
  })
  await expect(page.getByText('Opening next.pdf')).toBeVisible()
  expect(await sounding(page)).toBe(0)
})

test('a preview pauses the reading at its place, one at a time', async ({ page }) => {
  await openNotes(page)
  await play(page)
  await expect.poll(async () => (await audio(page)).currentTime).toBeGreaterThan(0.3)
  await button(page, /^Voice/).click()
  await button(page, /^Preview Emma/).click()
  await button(page, /^Preview George/).click()
  await expect(button(page, /^Stop George/)).toBeVisible()
  await expect.poll(() => sounding(page)).toBe(1)
  await expect(button(page, /^Stop/)).toHaveCount(1)
  await expect(button(page, 'Play')).toBeVisible()
  await expect(button(page, /^Stop George/)).toHaveCount(0) // it ends by itself
  expect(await sounding(page)).toBe(0)
  expect(await reading(page)).toBe(FIRST[0])
  await play(page)
  await expect.poll(() => sounding(page)).toBe(1)
  expect(await spoken(page)).toHaveLength(1) // went on, not again
})

for (const width of [375, 1440]) {
  test(`the bar fits at ${width} px and never covers what is read`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 })
    await openNotes(page)
    const bar = page.getByRole('region', { name: 'Player' })
    const { height, y } = (await bar.boundingBox())!
    expect(y + height).toBe(700)
    expect(height).toBeLessThan(width === 375 ? 125 : 72)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bottom-bar'))).toBe(`${height}px`)
    for (const b of [...(await bar.getByRole('button').all()), page.getByRole('slider')]) {
      const box = (await b.boundingBox())!
      expect(box.height).toBeGreaterThanOrEqual(44)
      expect(box.width).toBeGreaterThanOrEqual(44)
      expect(box.x + box.width).toBeLessThanOrEqual(width)
    }
    await page.evaluate(() => window.scrollTo(0, 99999))
    const last = (await page.getByTestId('page-2').boundingBox())!
    expect(last.y + last.height).toBeLessThan(y)
    await button(page, /^Voice/).click()
    const picker = (await page.getByRole('dialog').boundingBox())!
    expect(picker.y).toBeGreaterThanOrEqual(52)
    expect(picker.x).toBeGreaterThanOrEqual(0)
    expect(picker.x + picker.width).toBeLessThanOrEqual(width)
  })
}

test.describe('with device voices', () => {
  /** A device with two voices, which are never heard, a graphics card, and no way to reach the model. */
  async function setup(page: Page, voices = ['Samantha', 'Daniel'], late = false) {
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
  const said = (page: Page) => page.evaluate(() => (window as unknown as Hooks).__said)
  const get = /^Get natural voices \(326 MB, one time\)$/

  test('reads with the first one, and asks before downloading anything', async ({ page }) => {
    const { asked } = await setup(page)
    await play(page)
    await expect.poll(() => said(page)).toEqual([`Samantha: ${FIRST[0]}`])
    await expect.poll(() => said(page)).toHaveLength(2)
    await button(page, /^Voice/).click()
    await expect(page.getByRole('dialog')).toContainText('Natural voices')
    await expect(button(page, get)).toBeVisible()
    await expect(page.getByRole('radio')).toHaveCount(2)
    expect(asked).toEqual([])
  })

  test('a download can be cancelled, fails with a message, and leaves a picked voice alone', async ({ page }) => {
    const { asked, fail } = await setup(page)
    await play(page)
    await button(page, /^Voice/).click()
    await button(page, get).click()
    await expect(page.getByRole('progressbar', { name: /^Downloading natural voices \(one time\)/ })).toBeVisible()
    await expect(page.getByText('0 of 326 MB')).toBeVisible()
    await expect(page.getByRole('dialog')).toBeFocused() // the button that had the focus is gone
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await button(page, /^Voice/).click()
    await expect.poll(() => asked.length).toBeGreaterThan(0)
    await page.getByRole('radio', { name: /^Daniel/ }).click()
    await expect.poll(async () => (await said(page)).at(-1)).toMatch(/^Daniel: /)
    await button(page, 'Cancel').click()
    await expect(page.getByRole('progressbar')).toHaveCount(0)
    await expect(page.getByRole('alert')).toHaveCount(0)

    fail()
    await button(page, get).click()
    await expect(page.getByRole('alert')).toHaveText("The download didn't finish. Check your connection, then try again.")
    await button(page, 'Try again').click()
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(page.getByRole('radio', { name: /^Daniel/ })).toBeChecked()
  })

  test('a click before the browser has found its voices is not lost', async ({ page }) => {
    await setup(page, undefined, true)
    await clickWord(page, 0, 0, 'Biology notes cover how living things grow and', 'cover')
    expect(await markedWord(page)).toBe('cover')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.evaluate(() => ((window as { __voices?: boolean }).__voices = true))
    await expect.poll(() => said(page)).toEqual(['Samantha: cover how living things grow and change.'])
  })

  test('without any voice, a click keeps the place and offers the download', async ({ page }) => {
    await setup(page, [])
    await expect(page.getByText('This device has no English voice. Get the natural voices to start listening.')).toBeVisible({ timeout: 8000 })
    await clickWord(page, 0, 0, 'Biology notes cover how living things grow and', 'cover')
    await expect(page.getByRole('dialog')).toBeVisible()
    expect(await markedWord(page)).toBe('cover')
  })

  /** The model is already on the device, run by a worker that does what the test says. */
  async function savedModel(page: Page) {
    await page.addInitScript(() => {
      const w = window as unknown as { __loaded: () => void; __loads: number; __workMs: number }
      w.__loads = 0
      w.__workMs = 0
      const file = () => new Response('x', { headers: { 'content-length': '1' } })
      Object.defineProperty(window, 'caches', { value: { has: async () => true, open: async () => ({ match: async () => file() }) } })
      const Original = window.Worker
      window.Worker = function (url: string | URL, options?: WorkerOptions) {
        if (!String(url).includes('kokoro')) return new Original(url, options)
        w.__loads++
        const worker = {
          terminate() {},
          onmessage: (_: { data: unknown }) => {},
          postMessage(m: { type: string }) {
            if (m.type === 'load') w.__loaded = () => worker.onmessage({ data: { type: 'ready', voiceIds: ['af_heart'] } })
            // A tenth of a second of speech, which takes __workMs to make.
            if (m.type === 'speak') setTimeout(() => worker.onmessage({ data: { type: 'clip', samples: new Float32Array(2400), sampleRate: 24000 } }), w.__workMs)
          },
        }
        return worker
      } as unknown as typeof Worker
    })
  }
  const finishLoading = (page: Page) => page.evaluate(() => (window as unknown as { __loaded: () => void }).__loaded())
  const loads = (page: Page) => page.evaluate(() => (window as unknown as { __loads: number }).__loads)

  test('play pressed while the saved natural voice loads is kept, unless it is taken back', async ({ page }) => {
    await savedModel(page)
    await setup(page, [])
    await expect(page.getByText('Getting the natural voices ready.')).toBeVisible({ timeout: 8000 })
    await clickWord(page, 0, 0, 'Biology notes cover how living things grow and', 'cover')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await button(page, 'Pause').click()
    await expect(button(page, 'Play')).toBeVisible()
    await play(page)
    await finishLoading(page)
    await expect.poll(() => sounding(page)).toBeGreaterThan(0)
    await expect(button(page, 'Pause')).toBeVisible()
  })

  test('a press that was taken back starts nothing', async ({ page }) => {
    await savedModel(page)
    await setup(page, [])
    await expect(page.getByText('Getting the natural voices ready.')).toBeVisible({ timeout: 8000 })
    await play(page)
    await button(page, 'Pause').click()
    await finishLoading(page)
    await expect(page.locator('.voice-button')).toContainText('Heart')
    await expect(button(page, 'Play')).toBeVisible()
    expect(await sounding(page)).toBe(0)
  })

  for (const voices of [['Samantha'], []]) {
    test(`slow natural voices are ${voices.length ? 'left out, and can be tried again' : 'used for want of another, with the same notice'}`, async ({ page }) => {
      await savedModel(page)
      await setup(page, voices)
      const slow = page.getByText('Natural voices are slow on this device. Best results: make the MP3 on a faster computer.')
      await page.evaluate(() => ((window as unknown as { __workMs: number }).__workMs = 120))
      await finishLoading(page)
      await expect(slow).toBeVisible({ timeout: 8000 })
      await expect(page.locator('.voice-button')).toContainText(voices[0] ?? 'Heart')
      await expect(button(page, 'Try again')).toHaveCount(voices.length)
      if (!voices.length) return
      await page.evaluate(() => ((window as unknown as { __workMs: number }).__workMs = 0))
      await button(page, 'Try again').click()
      await expect.poll(() => loads(page)).toBe(2)
      await finishLoading(page)
      await expect(page.locator('.voice-button')).toContainText('Heart')
      await expect(slow).toHaveCount(0)
    })
  }

  test('an online voice is used only when picked, and says what it does', async ({ page }) => {
    await setup(page, ['Microsoft Aria Online (Natural)'])
    await expect(page.getByText('Choose a voice to start listening.')).toBeVisible()
    await button(page, 'Choose a voice').click()
    await expect(page.getByText('A voice marked online sends the text it reads to the company that provides it.')).toBeVisible()
    await page.getByRole('radio', { name: 'Aria, natural (US) · online' }).click()
    await play(page)
    await expect.poll(() => said(page)).toHaveLength(1)
  })
})
