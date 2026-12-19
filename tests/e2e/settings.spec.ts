import { expect, test, type Page } from '@playwright/test'
import { asFile, columnsPdf, fixture, footersPdf, STAMP, stampsPdf } from './pdfs'
import { button, clickWord, finishLoading, FIRST, markedWord, openNotes, openWithDevice, play, reading, said, savedModel, sounding, speed, spoken, spokenWith, watchAudio } from './reader'

const LINE = 'When conditions are good, it can split in'
const REST = 'good, it can split in under an hour.'
const offer = (page: Page) => page.getByText(/^Resume from page/)
const skipHeaders = (page: Page) => page.getByRole('checkbox', { name: 'Skip headers and page numbers' })
const places = (page: Page) => page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('pdfnarrator:resume:')))

const openPdf = async (page: Page, name: string, bytes: Uint8Array) => {
  await page.locator('input[type=file]').setInputFiles(asFile(name, bytes))
  await expect(page.getByRole('heading', { name })).toBeVisible()
}

test.beforeEach(({ page }) => watchAudio(page))

/** Reads from "good," on page 2, stops there, and opens the same file on a new visit. */
async function comeBack(page: Page) {
  await openNotes(page)
  await clickWord(page, 1, 1, LINE, 'good,')
  await expect.poll(() => places(page)).toHaveLength(1)
  await openNotes(page)
  await expect(offer(page)).toHaveText('Resume from page 2?')
}

test('a reload keeps the voice, the speed and the header setting', async ({ page }) => {
  await openNotes(page)
  await speed(page, '1.5')
  await button(page, /^Voice/).click()
  await page.getByRole('radio', { name: /^George/ }).click()
  await skipHeaders(page).uncheck()
  await openNotes(page)
  await expect(page.getByRole('slider', { name: 'Speed' })).toHaveValue('1.5')
  await expect(button(page, /^Voice: George/)).toBeVisible()
  await button(page, /^Voice/).click()
  await expect(skipHeaders(page)).not.toBeChecked()
  await play(page)
  await expect.poll(() => spoken(page)).toHaveLength(1)
  expect((await spoken(page))[0]).toContain('Biology Notes')
  expect(await spokenWith(page)).toEqual(['bm_george'])
})

test('resumes at the exact word after a reload, only when asked', async ({ page }) => {
  await comeBack(page)
  const [[key, value]] = await places(page)
  expect(key).toMatch(/^pdfnarrator:resume:[0-9a-f]{64}$/)
  expect(Object.keys(JSON.parse(value)).sort()).toEqual(['at', 'item', 'offset', 'page'])
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(await spoken(page)).toEqual([])
  expect(await reading(page)).toBeUndefined()

  await button(page, 'Resume').focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => spoken(page)).toEqual([REST])
  expect(await markedWord(page)).toBe('good,')
  await expect(offer(page)).toHaveCount(0)
  await expect(button(page, 'Pause')).toBeFocused()
  await expect(page.getByTestId('page-1')).toBeInViewport()
})

test('start over reads from the beginning and forgets the place', async ({ page }) => {
  await comeBack(page)
  await button(page, 'Start over').click()
  await expect.poll(() => spoken(page)).toEqual([FIRST[0]])
  await expect(offer(page)).toHaveCount(0)
  expect(await places(page)).toEqual([])
})

test('playing or clicking a word answers the offer, and only reading replaces the place', async ({ page }) => {
  await comeBack(page)
  const before = await places(page)
  await button(page, 'Next sentence').click() // looks around, without reading
  await page.keyboard.press('ArrowRight')
  expect(await reading(page)).not.toBeUndefined()
  expect(await places(page)).toEqual(before)
  await expect(offer(page)).toBeVisible()
  await button(page, 'Resume').click()
  await expect.poll(() => spoken(page)).toEqual([REST])

  await openNotes(page)
  await expect.poll(async () => {
    await page.keyboard.press('ArrowRight') // does nothing until the voices are there
    return reading(page)
  }).toContain('Summary') // the last sentence
  expect(await places(page)).toHaveLength(1)
  await button(page, 'Start over').click()
  await expect.poll(() => spoken(page)).toEqual([FIRST[0]])
  await expect(offer(page)).toHaveCount(0)

  await comeBack(page)
  await play(page)
  await expect(offer(page)).toHaveCount(0)
  await expect.poll(() => spoken(page)).toEqual([FIRST[0]])

  await comeBack(page)
  await clickWord(page, 2, 1, 'surprisingly well organised.', 'well')
  await expect(offer(page)).toHaveCount(0)
  await expect.poll(() => spoken(page)).toEqual(['well organised.'])
})

test('forgets the place when reading reaches the end', async ({ page }) => {
  await openNotes(page)
  await speed(page, '2')
  await clickWord(page, 2, 0, 'Summary: cells are small, busy and', 'busy')
  await expect.poll(() => places(page)).toHaveLength(1)
  await expect(page.getByText('End of the document')).toBeAttached()
  expect(await places(page)).toEqual([])
})

test('the header setting changes while reading, without losing the word', async ({ page }) => {
  await openNotes(page)
  await clickWord(page, 1, 1, LINE, 'good,')
  await expect.poll(() => spoken(page)).toEqual([REST])
  await button(page, /^Voice/).click()
  await expect(skipHeaders(page)).toBeChecked()
  const y = await page.evaluate(() => scrollY)
  await skipHeaders(page).uncheck()
  expect(await markedWord(page)).toBe('good,')
  await expect.poll(() => spoken(page)).toEqual([REST, REST])
  expect(await sounding(page)).toBe(1)
  expect(await page.evaluate(() => scrollY)).toBe(y)
  await page.keyboard.press('Escape')

  // The header can be clicked now.
  const sheet = page.getByTestId('page-1')
  const header = sheet.locator('[data-item]', { hasText: 'Biology Notes' })
  await header.click({ position: { x: 4, y: 4 } })
  expect(await markedWord(page)).toBe('Biology')
  await expect.poll(async () => (await spoken(page)).at(-1)).toMatch(/^Biology Notes/)

  // Gone again: goes on with the next word on the page.
  await button(page, /^Voice/).click()
  await skipHeaders(page).check()
  await expect.poll(async () => (await spoken(page)).at(-1)).toBe('divides fast.')
  expect(await markedWord(page)).toBe('divides')
})

test('the header setting keeps a paused reading paused', async ({ page }) => {
  await openNotes(page)
  await clickWord(page, 1, 1, LINE, 'good,')
  await expect.poll(() => spoken(page)).toHaveLength(1)
  await button(page, 'Pause').click()
  await button(page, /^Voice/).click()
  await skipHeaders(page).uncheck()
  expect(await markedWord(page)).toBe('good,')
  await expect(button(page, 'Play')).toBeVisible()
  expect(await sounding(page)).toBe(0)

  // Nor does it bring back a reader who is looking at something else.
  await page.setViewportSize({ width: 1280, height: 500 })
  await page.mouse.move(300, 250)
  await page.mouse.wheel(0, 9999)
  await expect(page.getByTestId('page-2')).toBeInViewport({ ratio: 0.3 })
  const y = await page.evaluate(() => {
    const now = performance.now.bind(performance)
    performance.now = () => now() + 6000 // following starts again by itself after 5 s
    return scrollY
  })
  await skipHeaders(page).check()
  expect(await reading(page)).toBe('When conditions are good, it can split in under an hour.')
  // A smooth scroll would be on its way after a few frames.
  expect(await page.evaluate(async () => {
    for (let i = 0; i < 10; i++) await new Promise(requestAnimationFrame)
    return scrollY
  })).toBe(y)

  await page.keyboard.press('Escape')
  await play(page)
  await expect.poll(() => spoken(page)).toEqual([REST, REST])
})

test('after the end, play still starts at the beginning when the header setting was changed', async ({ page }) => {
  await openNotes(page)
  await speed(page, '2')
  await clickWord(page, 2, 1, 'surprisingly well organised.', 'organised.')
  await expect(page.getByText('End of the document')).toBeAttached()
  await button(page, /^Voice/).click()
  await skipHeaders(page).uncheck()
  await page.keyboard.press('Escape')
  await play(page)
  await expect.poll(async () => (await spoken(page))[1]).toContain('Biology Notes')
})

test('everything works with storage blocked', async ({ page }) => {
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()))
  await page.addInitScript(() => Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('blocked', 'SecurityError') } }))
  await openNotes(page)
  await speed(page, '1.5')
  await clickWord(page, 1, 1, LINE, 'good,')
  await expect.poll(() => spoken(page)).toEqual([REST])
  await button(page, /^Voice/).click()
  await skipHeaders(page).uncheck()
  await expect.poll(() => spoken(page)).toEqual([REST, REST])
  await openNotes(page)
  await expect(page.getByRole('slider', { name: 'Speed' })).toHaveValue('1')
  await expect(offer(page)).toHaveCount(0)
  expect(problems).toEqual([])
})

test('slow hashing holds nothing up, and never speaks for another file', async ({ page }) => {
  await comeBack(page)
  await page.addInitScript(() => {
    const w = window as unknown as { __hashes: (() => void)[]; __hashed: number }
    w.__hashes = []
    w.__hashed = 0
    const digest = crypto.subtle.digest.bind(crypto.subtle)
    crypto.subtle.digest = async (...args) => {
      await new Promise<void>((r) => w.__hashes.push(r))
      const hash = await digest(...args)
      w.__hashed++
      return hash
    }
  })
  const hashes = () => page.evaluate(() => (window as unknown as { __hashes: unknown[] }).__hashes.length)
  const finish = (i: number) => page.evaluate((i) => (window as unknown as { __hashes: (() => void)[] }).__hashes[i](), i)
  await openNotes(page) // shows the pages while the first hash is still missing
  await expect.poll(hashes).toBe(1)
  await openPdf(page, 'columns.pdf', await columnsPdf()) // has text at the saved place too
  await expect.poll(hashes).toBe(2)
  await finish(0)
  // What follows the hash has happened after a few frames.
  expect(await page.evaluate(async () => {
    while (!(window as unknown as { __hashed: number }).__hashed) await new Promise(requestAnimationFrame)
    for (let i = 0; i < 10; i++) await new Promise(requestAnimationFrame)
    return document.querySelector('.player')!.textContent
  })).not.toContain('Resume')

  // A place read before the hash is known is saved once it is.
  await page.getByTestId('page-0').locator('[data-item]', { hasText: 'lefty ends.' }).click()
  await expect.poll(() => spoken(page)).toHaveLength(1)
  expect(await places(page)).toHaveLength(1)
  await finish(1)
  await expect.poll(() => places(page)).toHaveLength(2)

  await page.locator('input[type=file]').setInputFiles(fixture('notes.pdf'))
  await expect.poll(hashes).toBe(3)
  await finish(2)
  await expect(offer(page)).toHaveText('Resume from page 2?')
})

for (const width of [375, 1440]) {
  test(`the offer fits at ${width} px and covers nothing`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 })
    await comeBack(page)
    const bar = (await page.getByRole('region', { name: 'Player' }).boundingBox())!
    expect(bar.y + bar.height).toBe(700)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    for (const name of ['Resume', 'Start over', 'Play']) {
      const box = (await button(page, name).boundingBox())!
      expect(box.height).toBeGreaterThanOrEqual(44)
      expect(box.y).toBeGreaterThanOrEqual(bar.y)
      expect(box.x + box.width).toBeLessThanOrEqual(width)
    }
    await page.evaluate(() => window.scrollTo(0, 99999))
    const last = (await page.getByTestId('page-2').boundingBox())!
    expect(last.y + last.height).toBeLessThan(bar.y)
    await button(page, /^Voice/).click()
    await expect(skipHeaders(page)).toBeInViewport()
  })
}

test('opening another file in the middle of a sentence leaves the place in the first alone', async ({ page }) => {
  await openNotes(page)
  await clickWord(page, 1, 1, LINE, 'good,')
  await expect.poll(() => places(page)).toHaveLength(1)
  const [first] = await places(page)
  expect(await sounding(page)).toBe(1)
  await openPdf(page, 'footers.pdf', await footersPdf())
  expect(await places(page)).toEqual([first])
  await page.getByTestId('page-1').locator('[data-item]', { hasText: 'Page number 2' }).click()
  await expect.poll(() => places(page)).toHaveLength(2)
  expect(await places(page)).toContainEqual(first)
})

test('skipping a footer that is being read, with nothing after it, is the end', async ({ page }) => {
  await openNotes(page)
  await openPdf(page, 'footers.pdf', await footersPdf())
  await button(page, /^Voice/).click()
  await skipHeaders(page).uncheck()
  await page.keyboard.press('Escape')
  await page.getByTestId('page-2').scrollIntoViewIfNeeded() // its text is there only when it is near
  await page.getByTestId('page-2').locator('[data-item]', { hasText: 'Sheet 3' }).click()
  await expect.poll(() => places(page)).toHaveLength(1)
  await button(page, /^Voice/).click()
  await skipHeaders(page).check()
  await expect(page.getByText('End of the document')).toBeAttached()
  expect(await reading(page)).toBe('Page number 3 has text.')
  expect(await sounding(page)).toBe(0)
  expect(await places(page)).toEqual([])
  await page.keyboard.press('Escape')
  await play(page)
  await expect.poll(async () => (await spoken(page)).at(-1)).toBe('Page number 1 has text.')
})

test('scanned pages with only a stamp and page numbers show the notice', async ({ page }) => {
  await openNotes(page)
  await openPdf(page, 'stamps.pdf', await stampsPdf())
  await expect(page.getByRole('alert')).toHaveText("This PDF looks like a scanned image, so there's no text to read. Scanned PDFs aren't supported yet.")
  await expect(page.getByRole('region', { name: 'Player' })).toHaveCount(0)
})

test('skipping all there is to read can be undone, without losing the place', async ({ page }) => {
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(e.message))
  await openNotes(page)
  await button(page, /^Voice/).click()
  await skipHeaders(page).uncheck()
  await page.keyboard.press('Escape')
  await openPdf(page, 'stamps.pdf', await stampsPdf())
  await expect(page.getByRole('alert')).toHaveCount(0)
  const stamp = page.getByTestId('page-1').locator('[data-item]', { hasText: 'Scanned' })
  await page.getByTestId('page-1').scrollIntoViewIfNeeded()
  await stamp.click()
  await expect.poll(() => places(page)).toHaveLength(1)
  const before = await places(page)
  const [word, sentence] = [await markedWord(page), await reading(page)]
  expect(STAMP).toContain(word)
  expect(word).not.toBe('')

  await button(page, /^Voice/).click()
  await skipHeaders(page).check()
  await expect(button(page, 'Play')).toBeVisible()
  expect(await sounding(page)).toBe(0)
  expect(await reading(page)).toBeUndefined()
  await page.keyboard.press('Escape')
  await stamp.click() // nothing to read there now
  await play(page) // shows the settings, where the way back is
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
  expect(await places(page)).toEqual(before)

  await skipHeaders(page).uncheck()
  expect(await markedWord(page)).toBe(word)
  expect(await reading(page)).toBe(sentence)
  await expect(button(page, 'Play')).toBeVisible() // silent until asked
  expect(await sounding(page)).toBe(0)
  expect(await places(page)).toEqual(before)
  await page.keyboard.press('Escape')
  const said = (await spoken(page)).length
  await play(page)
  await expect.poll(async () => (await spoken(page)).slice(said)).toEqual([(await spoken(page))[said - 1]])
  expect(problems).toEqual([])
})

test('another tab does not bring an online voice back', async ({ page, context }) => {
  const online = ['Microsoft Aria Online (Natural)']
  const aria = 'Aria, natural (US) · online'
  await openWithDevice(page, online)
  await button(page, 'Choose a voice').click()
  await page.getByRole('radio', { name: aria }).click()
  const second = await context.newPage()
  await openWithDevice(second, online)
  await button(second, /^Voice: Aria/).click()
  await button(second, /^Get natural voices/).click()
  await speed(page, '1.5')

  const later = await context.newPage()
  await openWithDevice(later, online)
  await expect(later.getByText('Choose a voice to start listening.')).toBeVisible()
  await expect(later.getByRole('slider', { name: 'Speed' })).toHaveValue('1.5')
  await play(later)
  expect(await said(later)).toEqual([])
})

test('gets the file of a saved voice only when it is played, and offline other voices go on', async ({ page, context }) => {
  await page.addInitScript(() => localStorage.setItem('pdfnarrator:settings:v1', '{"naturalId":"bm_george"}'))
  await savedModel(page, ['af_heart'])
  const { asked, fail } = await openWithDevice(page, [])
  await expect(page.getByText('Getting the natural voices ready.')).toBeVisible({ timeout: 8000 })
  await finishLoading(page)
  await expect(button(page, /^Voice: George/)).toBeVisible()
  expect(asked).toEqual([])

  await context.setOffline(true)
  fail()
  await play(page)
  await expect(page.getByRole('alert')).toHaveText("You're offline, and this voice needs the internet. Reconnect, or choose another voice.")
  expect(asked.every((url) => url.endsWith('bm_george.bin'))).toBe(true)
  await button(page, /^Voice/).click()
  await page.getByRole('radio', { name: /^Heart/ }).click()
  await page.keyboard.press('Escape')
  await play(page)
  await expect.poll(() => sounding(page)).toBe(1)
  await expect(page.getByRole('alert')).toHaveCount(0)
})

/** Holds back the bytes of a file until it is released. */
async function slowFile(page: Page, name: string) {
  await page.evaluate((name) => {
    const original = File.prototype.arrayBuffer
    File.prototype.arrayBuffer = async function () {
      if (this.name === name) await new Promise<void>((r) => ((window as unknown as { release: () => void }).release = r))
      return original.call(this)
    }
  }, name)
  return () => page.evaluate(() => (window as unknown as { release: () => void }).release())
}

test('playing the old file while another one opens does not answer the offer of the new one', async ({ page }) => {
  await comeBack(page)
  await openPdf(page, 'footers.pdf', await footersPdf())
  const release = await slowFile(page, 'notes.pdf')
  await page.locator('input[type=file]').setInputFiles(fixture('notes.pdf'))
  await expect(page.getByText('Opening notes.pdf')).toBeAttached()
  await play(page)
  await expect.poll(() => sounding(page)).toBe(1)
  await release()
  await expect(offer(page)).toHaveText('Resume from page 2?')
  await expect(button(page, 'Play')).toBeVisible()
  expect(await sounding(page)).toBe(0)
  await button(page, 'Resume').click()
  await expect.poll(async () => (await spoken(page)).at(-1)).toBe(REST)
})

test.describe('while the saved natural voice loads', () => {
  test.beforeEach(async ({ page }) => {
    await savedModel(page)
    await openWithDevice(page, [])
    await expect(page.getByText('Getting the natural voices ready.')).toBeVisible({ timeout: 8000 })
    await button(page, /^Voice/).click()
    await skipHeaders(page).uncheck()
    await page.keyboard.press('Escape')
  })
  const skip = async (page: Page) => {
    await button(page, /^Voice/).click()
    await skipHeaders(page).check()
    await page.keyboard.press('Escape')
  }

  test('a press of play is dropped when nothing is left to read, and can be made again', async ({ page }) => {
    await openPdf(page, 'stamps.pdf', await stampsPdf())
    await play(page)
    await expect(button(page, 'Pause')).toBeVisible()
    await skip(page)
    await expect(button(page, 'Play')).toBeVisible()
    await button(page, /^Voice/).click()
    await skipHeaders(page).uncheck()
    await page.keyboard.press('Escape')
    await finishLoading(page)
    await expect(page.locator('.voice-button')).toContainText('Heart')
    await expect(button(page, 'Play')).toBeVisible()
    expect(await sounding(page)).toBe(0)
    await play(page)
    await expect(page.getByText('End of the document')).toBeAttached()
  })

  test('a press of play on the old file does not leave the next one waiting', async ({ page }) => {
    const release = await slowFile(page, 'footers.pdf')
    await page.locator('input[type=file]').setInputFiles(asFile('footers.pdf', await footersPdf()))
    await expect(page.getByText('Opening footers.pdf')).toBeAttached()
    await play(page)
    await expect(button(page, 'Pause')).toBeVisible()
    await release()
    await expect(page.getByRole('heading', { name: 'footers.pdf' })).toBeVisible()
    await expect(button(page, 'Play')).toBeVisible()
  })

  test('play reads from the beginning when the place was in a footer that is skipped now', async ({ page }) => {
    await openPdf(page, 'footers.pdf', await footersPdf())
    await page.getByTestId('page-2').scrollIntoViewIfNeeded()
    await page.getByTestId('page-2').locator('[data-item]', { hasText: 'Sheet 3' }).click()
    await button(page, 'Pause').click()
    await skip(page)
    await play(page)
    // The clips are too short for a word to be marked, so this looks at the sentence, in every frame.
    const fromTheStart = page.waitForFunction(() => [...(CSS.highlights.get('reading') ?? [])]
      .some((r) => (r as Range).toString() === 'Page number 1 has text.'))
    await finishLoading(page)
    await fromTheStart
  })
})
