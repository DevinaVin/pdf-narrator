import { readFile } from 'node:fs/promises'
import { devices, expect, test, type Page } from '@playwright/test'
import { asFile, longPdf } from './pdfs'
import { button, clickWord, finishLoading, openNotes, openWithDevice, play, savedModel, sounding, speed, spoken, watchAudio, type Hooks } from './reader'

const made = (page: Page) => page.evaluate(() => ((window as unknown as Hooks).__synth ?? []).map((c) => c.text))
const dialog = (page: Page) => page.getByRole('dialog')
const openDialog = async (page: Page) => {
  await button(page, 'Download MP3').click()
  await expect(dialog(page)).toBeVisible()
}
const voiceOf = (page: Page) => dialog(page).getByRole('combobox', { name: 'Voice' })
const makeMp3 = (page: Page) => dialog(page).getByRole('button', { name: /make MP3$/i })
const mp3Button = (page: Page) => page.getByRole('button', { name: /^(MP3 \d+%|Preparing MP3)$/ })
const openLong = async (page: Page, pages: number, name = 'long.pdf') => {
  await page.locator('input[type=file]').setInputFiles(asFile(name, await longPdf(pages)))
  await expect(page.getByRole('heading', { name })).toBeVisible()
}
/** Whether the browser would ask before leaving. */
const guarded = (page: Page) => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })))

/** Presses the button and returns the file, with its length worked out from its frames: 24 ms each, 192 bytes at 64 kbps. */
async function download(page: Page, act = () => makeMp3(page).click()) {
  const [file] = await Promise.all([page.waitForEvent('download'), act()])
  const bytes = await readFile(await file.path())
  return { name: file.suggestedFilename(), bytes, secs: (bytes.length / 192) * 0.024 }
}
/** What the fake voice makes of these sentences, with the pauses given. */
const secsOf = (texts: string[], pauses: number) => texts.join('').length * 0.06 + pauses

test.beforeEach(({ page }) => watchAudio(page))

test('saves the whole document, with the name of the PDF', async ({ page }) => {
  const asked: string[] = []
  page.on('request', (r) => asked.push(r.url()))
  await openNotes(page)
  await openDialog(page)
  await expect(dialog(page)).toContainText('Takes less than a minute to make. The file will be less than 1 MB.')
  await expect(voiceOf(page)).toHaveValue('af_heart')
  await expect(dialog(page)).not.toContainText(/normal speed|downloaded first|Device voices|10 minutes/)
  const { name, bytes, secs } = await download(page)
  expect(name).toBe('notes.mp3')
  expect([bytes[0], bytes[1]]).toEqual([0xff, 0xf3])
  const texts = await made(page)
  expect(texts[0]).toBe('Biology notes cover how living things grow and change.')
  expect(texts.at(-1)).toContain('organised')
  expect(texts.join()).not.toContain('Biology Notes')
  const speech = secsOf(texts, 0)
  expect(secs).toBeGreaterThan(speech + (texts.length - 1) * 0.25)
  expect(secs).toBeLessThan(speech + (texts.length - 1) * 0.6 + 0.11)

  await expect(dialog(page).getByRole('heading', { name: 'notes.mp3 is ready' })).toBeVisible()
  expect((await download(page, () => page.getByRole('link', { name: 'Save MP3' }).click())).bytes).toEqual(bytes)
  expect(asked.filter((url) => !url.startsWith('http://localhost:4173/') && !/^(blob|data):/.test(url))).toEqual([])
  expect(await sounding(page)).toBe(0)
})

test('saves from the exact word, with the header setting as it was', async ({ page }) => {
  await openNotes(page)
  await openDialog(page)
  await expect(page.getByRole('radio', { name: /^From current position/ })).toBeDisabled()
  await page.keyboard.press('Escape')
  await clickWord(page, 2, 0, 'Summary: cells are small, busy and', 'busy')
  await button(page, 'Pause').click()
  await openDialog(page)
  await page.getByRole('radio', { name: /^From current position/ }).check()
  await expect(dialog(page)).toContainText('Starts at “busy and surprisingly well organised.”')
  const before = (await made(page)).length
  const { secs } = await download(page)
  expect((await made(page)).slice(before)).toEqual(['busy and surprisingly well organised.'])
  expect(Math.abs(secs - secsOf(['busy and surprisingly well organised.'], 0))).toBeLessThan(0.11)

  await button(page, 'Make another MP3').click()
  await button(page, 'Close').click()
  await button(page, /^Voice/).click()
  await page.getByRole('checkbox', { name: 'Skip headers and page numbers' }).uncheck()
  await page.keyboard.press('Escape')
  await openDialog(page)
  await download(page)
  expect((await made(page)).join(' ')).toContain('Biology Notes')
})

test('cancels, and the page can be left without a question again', async ({ page }) => {
  await openNotes(page)
  await openLong(page, 60)
  await openDialog(page)
  expect(await guarded(page)).toBe(false)
  await makeMp3(page).click()
  await expect(page.getByRole('progressbar', { name: 'Progress of the MP3' })).toBeVisible()
  await expect.poll(async () => (await made(page)).length).toBeGreaterThan(2)
  expect(await guarded(page)).toBe(true)
  await button(page, 'Cancel').click()
  await expect(makeMp3(page)).toBeVisible()
  await expect(dialog(page).getByRole('heading')).toBeFocused()
  expect(await guarded(page)).toBe(false)
  const count = (await made(page)).length
  expect(count).toBeLessThan(60)

  expect((await download(page)).name).toBe('long.mp3') // and it can be started again
  expect((await made(page)).length).toBe(count + 60) // nothing more came from the first one
})

test('opening another PDF leaves a running export alone', async ({ page }) => {
  await openNotes(page)
  await openLong(page, 60)
  await openDialog(page)
  const file = page.waitForEvent('download')
  await makeMp3(page).click()
  await button(page, 'Close').click()
  await expect(mp3Button(page)).toBeVisible()
  await openLong(page, 1, 'other.pdf')
  await mp3Button(page).click()
  await expect(dialog(page).getByRole('heading', { name: 'Making long.mp3' })).toBeVisible()
  expect((await file).suggestedFilename()).toBe('long.mp3')
  expect(await made(page)).toEqual(Array.from({ length: 60 }, (_, i) => `Sheet ${i + 1} talks about cells.`))
  await button(page, 'Make another MP3').click()
  expect((await download(page)).name).toBe('other.mp3')
})

test('reads aloud during an export, with the dialog closed', async ({ page }) => {
  await openNotes(page)
  await openLong(page, 80)
  await openDialog(page)
  const file = page.waitForEvent('download')
  await makeMp3(page).click()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toBeHidden()
  await expect(mp3Button(page)).toBeFocused()
  await play(page)
  await expect.poll(() => spoken(page)).toContain('Sheet 1 talks about cells.')
  await expect.poll(() => sounding(page)).toBe(1)
  await expect(mp3Button(page)).toBeVisible()
  await expect.poll(() => spoken(page)).toContain('Sheet 2 talks about cells.')
  await file
  await expect(button(page, 'MP3 ready')).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('is used with the keyboard, without moving the reading behind it', async ({ page }) => {
  await openNotes(page)
  await button(page, 'Download MP3').focus()
  await page.keyboard.press('Enter')
  await expect(makeMp3(page)).toBeVisible()
  await expect(dialog(page).locator(':focus')).toHaveCount(1)
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement!.closest('dialog'))).toBe(true)
  }
  await button(page, 'Close').focus()
  await page.keyboard.press('ArrowRight')
  expect(await page.evaluate(() => (window as unknown as Hooks).__reading)).toBeUndefined()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toBeHidden()
  await expect(button(page, 'Download MP3')).toBeFocused()
})

test('mentions normal speed only when reading is faster or slower', async ({ page }) => {
  await openNotes(page)
  await speed(page, '1.5')
  await openDialog(page)
  await expect(dialog(page)).toContainText('The MP3 is made at normal speed (1×).')
})

test('with a device voice uses Heart, and downloads only after asking', async ({ page }) => {
  const { asked, fail } = await openWithDevice(page)
  fail()
  await openDialog(page)
  await expect(dialog(page)).toContainText("Device voices can't be saved to a file, so the MP3 uses the Heart voice.")
  await expect(dialog(page)).toContainText('That is 326 MB, one time.')
  expect(asked).toEqual([])
  await voiceOf(page).selectOption('bm_george')
  await button(page, 'Download voice (326 MB) and make MP3').click()
  await expect(page.getByRole('alert')).toHaveText("The download didn't finish. Check your connection, then try again.")
  expect(asked.length).toBeGreaterThan(0)
  expect(await guarded(page)).toBe(false)
  await button(page, 'Change options').click()
  await expect(button(page, 'Download voice (326 MB) and make MP3')).toBeVisible()
  await expect(voiceOf(page)).toHaveValue('bm_george')
})

test('trying again after the download was cancelled elsewhere asks before downloading', async ({ page }) => {
  const { asked } = await openWithDevice(page)
  await button(page, /^Voice/).click()
  await button(page, /^Get natural voices/).click()
  await expect.poll(() => asked.length).toBeGreaterThan(0)
  await page.keyboard.press('Escape')
  await openDialog(page)
  await expect(dialog(page)).toContainText('The natural voices are being downloaded: 0 of 326 MB.')
  await makeMp3(page).click()
  await expect(page.getByRole('progressbar', { name: 'Download of the voice' })).toHaveAttribute('value', '0')
  await expect(dialog(page)).toContainText('0 of 326 MB')
  await button(page, 'Close').click()
  await page.getByRole('region', { name: 'Player' }).getByRole('button', { name: 'Cancel' }).click()
  await button(page, 'MP3 failed').click()
  await expect(page.getByRole('alert')).toHaveText('The download of the natural voices was stopped.')
  const before = asked.length
  await button(page, 'Try again').click()
  await expect(dialog(page)).toContainText('That is 326 MB, one time.')
  expect(asked.length).toBe(before)
  await button(page, 'Download voice (326 MB) and make MP3').click()
  await expect.poll(() => asked.length).toBeGreaterThan(before)
  await button(page, 'Cancel').click()
})

test('trying again for the whole document still offers the place of the reader', async ({ page }) => {
  const { fail } = await openWithDevice(page)
  fail()
  await clickWord(page, 0, 0, 'Biology notes cover how living things grow and', 'cover')
  await openDialog(page)
  await voiceOf(page).selectOption('bf_emma')
  await makeMp3(page).click()
  await button(page, 'Try again').click()
  await expect(page.getByRole('radio', { name: 'Whole document' })).toBeChecked()
  await expect(page.getByRole('radio', { name: /^From current position/ })).toBeEnabled()
  await expect(voiceOf(page)).toHaveValue('bf_emma')
})

test('trying again is about the document that failed, not the one that is open now', async ({ page }) => {
  const { fail } = await openWithDevice(page)
  fail()
  await openDialog(page)
  await makeMp3(page).click()
  await expect(button(page, 'Try again')).toBeVisible()
  await button(page, 'Close').click()
  await openLong(page, 1, 'other.pdf')
  await button(page, 'MP3 failed').click()
  await button(page, 'Try again').click()
  await expect(dialog(page).getByRole('heading', { name: 'Download notes.mp3' })).toBeVisible()
  await expect(dialog(page)).not.toContainText('Click a word') // there is another document behind the dialog
  await button(page, 'Close').click()
  await openDialog(page)
  await expect(dialog(page).getByRole('heading', { name: 'Download other.mp3' })).toBeVisible()
})

test.describe('on a phone', () => {
  const { userAgent, viewport, isMobile, hasTouch } = devices['iPhone 13']
  test.use({ userAgent, viewport, isMobile, hasTouch })

  test('uses its own small model, and frees it when cancelled or done', async ({ page }) => {
    await savedModel(page, ['af_heart'])
    await page.addInitScript(() => {
      const w = window as unknown as { __ended: number; Worker: typeof Worker }
      w.__ended = 0
      const Stub = w.Worker
      w.Worker = function (url: string | URL, options?: WorkerOptions) {
        const worker = new Stub(url, options)
        if (String(url).includes('kokoro')) worker.terminate = () => void w.__ended++
        return worker
      } as unknown as typeof Worker
    })
    const count = (name: '__ended' | '__loads') => page.evaluate((name) => (window as unknown as Record<string, number>)[name], name)
    await openWithDevice(page)
    await openDialog(page)
    await expect(dialog(page)).not.toContainText('downloaded first') // it is there already, with this voice
    expect(await count('__loads')).toBe(0)
    await page.evaluate(() => ((window as unknown as { __workMs: number }).__workMs = 60_000))
    await makeMp3(page).click()
    await expect(dialog(page)).toContainText('Getting the voice ready')
    await finishLoading(page)
    await expect(page.getByRole('progressbar', { name: 'Progress of the MP3' })).toBeVisible()
    await expect(dialog(page)).toContainText('0%')
    await button(page, 'Cancel').click()
    expect(await count('__ended')).toBe(1)

    await page.evaluate(() => ((window as unknown as { __workMs: number }).__workMs = 0))
    const file = page.waitForEvent('download')
    await makeMp3(page).click()
    await expect.poll(() => count('__loads')).toBe(2)
    await finishLoading(page)
    expect((await file).suggestedFilename()).toBe('notes.mp3')
    await expect.poll(() => count('__ended')).toBe(2)
  })

  test('mentions the small file of a voice that is not here yet', async ({ page }) => {
    await savedModel(page, ['bm_george'])
    const { asked } = await openWithDevice(page)
    await openDialog(page)
    await expect(dialog(page)).toContainText('The Heart voice has to be downloaded first. That is about 0.5 MB, one time.')
    await expect(button(page, 'Make MP3')).toBeEnabled()
    expect(asked).toEqual([])
  })

  test('offers the natural voices for the MP3, where they cannot be listened to', async ({ page }) => {
    await savedModel(page, ['af_heart', 'bm_george'])
    await page.addInitScript(() => {
      const w = window as unknown as { __voicesUsed: string[]; Worker: typeof Worker }
      w.__voicesUsed = []
      const Stub = w.Worker
      w.Worker = function (url: string | URL, options?: WorkerOptions) {
        const worker = new Stub(url, options)
        const post = worker.postMessage
        worker.postMessage = (m: { type: string; voiceId: string }) => {
          if (m.type === 'speak') w.__voicesUsed.push(m.voiceId)
          post.call(worker, m)
        }
        return worker
      } as unknown as typeof Worker
    })
    await openWithDevice(page)
    await openDialog(page)
    await voiceOf(page).selectOption({ label: 'George, steady (UK, male)' })
    await expect(dialog(page)).toContainText('so the MP3 uses the George voice.')
    const file = page.waitForEvent('download')
    await makeMp3(page).click()
    await finishLoading(page)
    await file
    expect([...new Set(await page.evaluate(() => (window as unknown as { __voicesUsed: string[] }).__voicesUsed))]).toEqual(['bm_george'])
    await button(page, 'Make another MP3').click()
    await button(page, 'Close').click()
    await expect(page.locator('.voice-button')).toContainText('Samantha') // what is listened to stays as it was
  })

  test('warns about a long export, and asks before the small model is downloaded', async ({ page }) => {
    const { asked } = await openWithDevice(page)
    await openLong(page, 200)
    await openDialog(page)
    await expect(dialog(page)).toContainText('Takes about 18 minutes to make. The file will be about 4 MB.')
    await expect(dialog(page)).toContainText('This will take more than 10 minutes. Keep this tab open until it is done.')
    await expect(button(page, 'Download voice (92 MB) and make MP3')).toBeEnabled()
    expect(asked).toEqual([])
  })

  test('has room for the buttons', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 740 })
    await openNotes(page)
    await expect(button(page, 'Download MP3')).toBeInViewport({ ratio: 1 })
    await expect(button(page, 'Open another')).toBeInViewport({ ratio: 1 })
    for (const name of ['Download MP3', 'Open another']) expect((await button(page, name).boundingBox())!.height).toBeGreaterThanOrEqual(44)
    expect((await page.getByRole('heading', { name: 'notes.pdf' }).boundingBox())!.width).toBeGreaterThan(70)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  })
})
