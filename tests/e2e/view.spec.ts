import { expect, test, type Page } from '@playwright/test'
import { asFile, COLUMN_LINE, COLUMNS, columnsPdf, fixture, longPdf, MIXED, mixedPdf, nonEmbeddedFontsPdf, wordCentres } from './pdfs'

type FileArg = Parameters<ReturnType<Page['locator']>['setInputFiles']>[0]

const COPY = {
  scanned: "There is no text to read in this PDF. Handwriting and unclear scans often can't be recognised.",
  locked: 'This PDF is password-protected. Remove the password and try again.',
  corrupt: "Couldn't open this file as a PDF.",
}

/** No clip ever starts to play, so the position moves only when a test moves it. player.spec.ts has the sound. */
test.beforeEach(({ page }) => page.addInitScript(() => {
  HTMLMediaElement.prototype.play = () => new Promise(() => {})
}))

const open = (page: Page, file: FileArg) => page.locator('input[type=file]').setInputFiles(file)
const pageBox = (page: Page, n: number) => page.getByTestId(`page-${n}`)
const layerReady = (page: Page, n: number) => expect(pageBox(page, n).locator('[data-item]').first()).toBeAttached()
const reading = (page: Page) => page.evaluate(() => (window as { __reading?: string }).__reading)
/** Text covered by one of the two highlights, range by range. */
const marked = (page: Page, name = 'reading') =>
  page.evaluate((n) => [...(CSS.highlights.get(n) ?? [])].map((r) => (r as Range).toString()), name)
const markedWord = async (page: Page) => (await marked(page, 'reading-word')).join('')

/** Clicks a point given in PDF units from the top left of a page that is `width` units wide. */
async function clickAt(page: Page, n: number, x: number, y: number, width = 612) {
  const el = pageBox(page, n)
  const box = (await el.boundingBox())!
  const scale = box.width / width
  await el.click({ position: { x: x * scale, y: y * scale } })
}

/** Body line `n` of a notes.pdf page (see scripts/make-fixtures.ts), distance from the top to the middle of its letters. */
const notesLineY = (n: number) => 792 * 0.08 + 40 + n * 18 - 4

async function openNotes(page: Page) {
  await page.goto('./?engine=fake')
  await open(page, fixture('notes.pdf'))
  await layerReady(page, 0)
}

async function clickDivides(page: Page) {
  const [divides] = await wordCentres('divides fast.', 72, 12)
  await pageBox(page, 1).scrollIntoViewIfNeeded()
  await layerReady(page, 1)
  await clickAt(page, 1, divides.x, notesLineY(0))
  await expect.poll(() => reading(page)).toBe('The cell divides fast.')
}

test('renders pages and hides header text from reading', async ({ page }) => {
  await openNotes(page)
  await expect(pageBox(page, 0)).toBeVisible()
  await expect(pageBox(page, 0).locator('canvas')).toBeVisible()
  await expect(page.locator('[data-testid^=page-]')).toHaveCount(3)
  await clickAt(page, 0, 90, 34) // "Biology Notes"
  expect(await reading(page)).toBeUndefined()
  expect(await marked(page)).toEqual([])
})

test('clicking a word highlights its sentence, across the page break', async ({ page }) => {
  await openNotes(page)
  await clickDivides(page)
  expect(await marked(page)).toEqual(['The cell', 'divides fast.'])
  expect(await markedWord(page)).toBe('divides')
})

test('a click lands on the exact word', async ({ page }) => {
  await openNotes(page)
  const lines = ['organism is made of one or more of them. The \uFB01rst', 'scientists to see cells used simple microscopes.']
  for (const [i, line] of lines.entries()) {
    for (const { word, x } of await wordCentres(line, 72, 12)) {
      await clickAt(page, 0, x, notesLineY(i + 2))
      expect(await markedWord(page)).toBe(word)
    }
  }
})

test('older browsers draw the page and get the same click and highlight', async ({ page }) => {
  const removeNewApis = () => {
    for (const type of [Map, WeakMap]) {
      delete (type.prototype as { getOrInsert?: unknown }).getOrInsert
      delete (type.prototype as { getOrInsertComputed?: unknown }).getOrInsertComputed
    }
  }
  await page.addInitScript(removeNewApis)
  await page.addInitScript(() => {
    delete (CSS as { highlights?: unknown }).highlights
    delete (Document.prototype as { caretPositionFromPoint?: unknown }).caretPositionFromPoint
  })
  let workerPatched = false
  await page.route(/pdf\.worker/, async (route) => {
    const response = await route.fetch()
    workerPatched = true
    await route.fulfill({ response, body: `(${removeNewApis})();\n${await response.text()}` })
  })
  await openNotes(page)
  expect(workerPatched).toBe(true)
  expect(await page.evaluate(() => 'highlights' in CSS || 'caretPositionFromPoint' in document)).toBe(false)
  // Some of the pixels are dark: the text was really drawn.
  await expect.poll(() => pageBox(page, 0).locator('canvas').evaluateAll(([canvas]) => {
    if (!canvas) return 0
    const { width, height } = canvas as HTMLCanvasElement
    const { data } = (canvas as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, width, height)
    return data.filter((v, i) => i % 4 === 0 && v < 80).length
  })).toBeGreaterThan(500)
  await clickDivides(page)
  await expect(page.locator('.reading')).toHaveText(['The cell', 'divides fast.'])
  await clickAt(page, 0, 85, notesLineY(0))
  await expect(page.locator('.reading')).toHaveText([/^Biology notes/, /^change/])
})

test('a click between lines stays in its column', async ({ page }) => {
  await page.goto('./?engine=fake')
  await open(page, asFile('columns.pdf', await columnsPdf()))
  const got: string[] = []
  for (const [n, { pitch, below }] of COLUMNS.entries()) {
    await pageBox(page, n).scrollIntoViewIfNeeded()
    await layerReady(page, n)
    await clickAt(page, n, 250, COLUMN_LINE + below)
    got.push(`${pitch}/${below} ${(await markedWord(page)).slice(0, 4)}`)
    // Just past a short line: that line, not the longer one above it, nor the level one in the other column.
    for (const x of [125, 200]) {
      await clickAt(page, n, x, COLUMN_LINE + 5 * pitch - 4)
      expect(await markedWord(page)).toBe('ends.')
    }
  }
  expect(got).toEqual(COLUMNS.map(({ pitch, below }) => `${pitch}/${below} left`))
})

test.describe('touch', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 412, height: 800 } })

  async function finger(page: Page) {
    const cdp = await page.context().newCDPSession(page)
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', x: number, y: number) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
    return { down: (x: number, y: number) => send('touchStart', x, y), move: (x: number, y: number) => send('touchMove', x, y), up: () => send('touchEnd', 0, 0) }
  }
  async function spot(page: Page, line: number, word: string, text: string) {
    const box = (await pageBox(page, 0).boundingBox())!
    const { x } = (await wordCentres(text, 72, 12)).find((w) => w.word === word)!
    return { x: box.x + (x * box.width) / 612, y: box.y + (notesLineY(line) * box.width) / 612 }
  }

  test('a wobbly tap still picks the word, a scroll does not', async ({ page }) => {
    await openNotes(page)
    const touch = await finger(page)
    const targets = [[0, 'Biology', 'Biology notes cover how living things grow and'], [3, 'scientists', 'scientists to see cells used simple microscopes.']] as const
    for (const [i, wobble] of [0, 5, 8, 12].entries()) {
      const [line, word, text] = targets[i % 2]
      const { x, y } = await spot(page, line, word, text)
      await touch.down(x, y)
      if (wobble) await touch.move(x, y + wobble)
      await touch.up()
      await expect.poll(() => markedWord(page), { message: `${wobble} px` }).toBe(word)
      await page.waitForTimeout(350) // longer than a double tap
    }
    const { x, y } = await spot(page, 1, 'unit', 'change. Cells are the basic unit of life, and every')
    await touch.down(x, y)
    for (let d = 20; d <= 100; d += 20) await touch.move(x, y - d)
    await touch.up()
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(30)
    expect(await markedWord(page)).toBe('scientists')
  })

  test('a long press that selects text does not move the position', async ({ page }) => {
    await openNotes(page)
    const touch = await finger(page)
    const first = await spot(page, 0, 'Biology', 'Biology notes cover how living things grow and')
    await page.touchscreen.tap(first.x, first.y)
    await expect.poll(() => markedWord(page)).toBe('Biology')
    const { x, y } = await spot(page, 3, 'scientists', 'scientists to see cells used simple microscopes.')
    await touch.down(x, y)
    await page.waitForTimeout(900) // the hold is what makes it a long press
    // Headless Chromium does not select on a long press, so do that part by hand.
    await page.evaluate(([px, py]) => getSelection()!.selectAllChildren(document.elementFromPoint(px, py)!), [x, y])
    await touch.up()
    // And some browsers might send a click after it anyway.
    await page.evaluate(([clientX, clientY]) => {
      const at = { clientX, clientY, bubbles: true, pointerType: 'touch' }
      const el = document.elementFromPoint(clientX, clientY)!
      el.dispatchEvent(new PointerEvent('pointerdown', at))
      el.dispatchEvent(new PointerEvent('click', at))
    }, [x, y])
    expect(await page.evaluate(() => getSelection()!.toString())).toContain('scientists')
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => r())))
    expect(await markedWord(page)).toBe('Biology')
  })
})

test('clicks beside the text take the nearest word, clicks far away do nothing', async ({ page }) => {
  await openNotes(page)
  await clickAt(page, 0, 300, 700) // empty lower half
  expect(await reading(page)).toBeUndefined()
  await clickAt(page, 0, 30, notesLineY(0)) // left margin
  expect(await markedWord(page)).toBe('Biology')
  await clickAt(page, 0, 480, notesLineY(1)) // right of the line end
  expect(await markedWord(page)).toBe('every')
  await clickAt(page, 0, 80, notesLineY(1) + 8) // gap between two lines
  expect(['change.', 'organism']).toContain(await markedWord(page))
})

test('selecting text by dragging does not move the position', async ({ page }) => {
  await openNotes(page)
  await clickAt(page, 0, 85, notesLineY(0))
  expect(await markedWord(page)).toBe('Biology')
  const box = (await pageBox(page, 0).boundingBox())!
  const s = box.width / 612
  await page.mouse.move(box.x + 74 * s, box.y + notesLineY(3) * s)
  await page.mouse.down()
  await page.mouse.move(box.x + 200 * s, box.y + notesLineY(3) * s, { steps: 5 })
  await page.mouse.up()
  expect(await page.evaluate(() => getSelection()!.toString())).toContain('scientists')
  expect(await markedWord(page)).toBe('Biology')
})

test('the highlight stays on the words after a resize', async ({ page }) => {
  /** Some systems keep room for a scrollbar beside it. */
  const available = () => page.evaluate(() => document.querySelector('.pages')!.clientWidth)
  await openNotes(page)
  await clickDivides(page)
  for (const width of [500, 1100]) {
    await page.setViewportSize({ width, height: 720 })
    await expect.poll(async () => (await pageBox(page, 1).boundingBox())!.width).toBeCloseTo(width === 500 ? await available() : 856.8, -1)
    expect(await marked(page)).toEqual(['The cell', 'divides fast.'])
    const [divides] = await wordCentres('divides fast.', 72, 12)
    await expect.poll(async () => {
      const box = (await pageBox(page, 1).boundingBox())!
      const r = await page.evaluate(() => {
        const { x, y, width, height } = ([...CSS.highlights.get('reading-word')!][0] as Range).getBoundingClientRect()
        return { x, y, width, height }
      })
      const s = box.width / 612
      return Math.hypot((r.x + r.width / 2 - box.x) / s - divides.x, (r.y + r.height / 2 - box.y) / s - notesLineY(0))
    }).toBeLessThan(4)
    await expect(pageBox(page, 1)).toBeInViewport()
  }
})

test('a resize keeps the reading position', async ({ page }) => {
  await page.goto('./?engine=fake')
  await open(page, asFile('long.pdf', await longPdf(40)))
  await layerReady(page, 0)
  await pageBox(page, 25).scrollIntoViewIfNeeded()
  await page.setViewportSize({ width: 420, height: 720 })
  await expect.poll(async () => (await pageBox(page, 25).boundingBox())!.width).toBeLessThan(420)
  await expect(pageBox(page, 25)).toBeInViewport()
})

test('mixed page sizes and rotated pages are shown and read correctly', async ({ page }) => {
  await page.goto('./?engine=fake')
  await open(page, asFile('mixed.pdf', await mixedPdf()))
  const words = await wordCentres('Alpha beta gamma.', 80, 20)
  for (const [n, p] of MIXED.entries()) {
    const sideways = p.rotate % 180 !== 0
    const [w, h] = sideways ? [p.height, p.width] : [p.width, p.height]
    await pageBox(page, n).scrollIntoViewIfNeeded()
    await layerReady(page, n)
    const box = (await pageBox(page, n).boundingBox())!
    expect(box.width / box.height).toBeCloseTo(w / h, 1)
    for (const { word, x } of words) {
      await clickAt(page, n, x, 93, w)
      expect(await markedWord(page)).toBe(word)
      const inside = await page.evaluate(([i]) => {
        const r = ([...CSS.highlights.get('reading-word')!][0] as Range).startContainer.parentElement!
        return r.closest('[data-testid]')!.getAttribute('data-testid') === `page-${i}`
      }, [n])
      expect(inside).toBe(true)
    }
  }
})

test('a long document keeps few canvases, a steady height, and its highlight', async ({ page }) => {
  await page.goto('./?engine=fake')
  await open(page, asFile('long.pdf', await longPdf(120)))
  await layerReady(page, 0)
  await clickAt(page, 0, 80, 187)
  const before = await marked(page)
  expect(before).toEqual(['Sheet 1 talks about cells.'])
  const height = () => page.evaluate(() => document.documentElement.scrollHeight)
  const h = await height()
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await layerReady(page, 119)
  await expect(pageBox(page, 0).locator('canvas')).toHaveCount(0)
  expect(await page.locator('[data-testid^=page-] canvas').count()).toBeLessThan(6)
  expect(await height()).toBe(h)
  await page.evaluate(() => window.scrollTo(0, 0))
  await layerReady(page, 0)
  await expect.poll(() => marked(page)).toEqual(before)
})

for (const motion of ['reduce', 'no-preference'] as const) {
  test(`a sentence at the edge is scrolled into view (motion: ${motion})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: motion })
    await page.addInitScript(() => {
      const w = window as unknown as { behaviors: unknown[] }
      w.behaviors = []
      const original = window.scrollTo.bind(window) as (o: ScrollToOptions) => void
      window.scrollTo = ((o: ScrollToOptions) => { w.behaviors.push(o.behavior); original(o) }) as typeof window.scrollTo
    })
    await openNotes(page)
    const box = (await pageBox(page, 0).boundingBox())!
    const lineTop = (n: number) => box.y + notesLineY(n) * (box.width / 612)
    const bar = (await page.getByRole('region', { name: 'Player' }).boundingBox())!.height
    await page.setViewportSize({ width: 1280, height: Math.round(lineTop(6) + 12 + bar) }) // the line is just above the player
    await page.mouse.click(box.x + 200, lineTop(6))
    await expect.poll(() => reading(page)).toBe('Mitochondria release energy')
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(50)
    expect(await page.evaluate(() => (window as unknown as { behaviors: unknown[] }).behaviors.at(-1))).toBe(motion === 'reduce' ? 'instant' : 'smooth')
  })
}

test('the line being read stays clear of an open message', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 500 })
  await openNotes(page)
  await open(page, fixture('locked.pdf'))
  await expect(page.getByRole('alert')).toHaveText(COPY.locked)
  const header = (await page.getByRole('banner').boundingBox())!
  // Bring the line right below the message, then read it.
  const top = (await pageBox(page, 1).boundingBox())!.y
  const line = top + (notesLineY(1) * 351) / 612
  await page.evaluate((d) => window.scrollBy({ top: d, behavior: 'instant' }), line - header.height - 10)
  await layerReady(page, 1)
  await page.mouse.click(90, header.height + 10)
  await expect.poll(() => reading(page)).toContain('When conditions are good')
  await expect.poll(() => page.evaluate(() => ([...CSS.highlights.get('reading-word')!][0] as Range).getBoundingClientRect().top))
    .toBeGreaterThan(header.height + 35)
})

/** Moves the reading position on without a click on the page. */
const next = (page: Page, times: number) =>
  page.getByRole('button', { name: 'Next sentence' }).evaluate((button, n) => {
    for (let i = 0; i < n; i++) (button as HTMLButtonElement).click()
  }, times)
const nextScrollEnd = (page: Page) => page.evaluateHandle(() => ({ done: new Promise((r) => window.addEventListener('scrollend', r, { once: true })) }))

test("following goes on after the app's own smooth scroll", async ({ page }) => {
  await page.goto('./?engine=fake')
  await open(page, asFile('long.pdf', await longPdf(12)))
  await layerReady(page, 0)
  let end = await nextScrollEnd(page)
  await next(page, 2)
  await end.evaluate((e) => e.done.then(() => {}))
  await expect(pageBox(page, 2)).toBeInViewport()
  await next(page, 2)
  await page.waitForFunction((y) => scrollY > y + 20, await page.evaluate(() => scrollY)) // on its way
  await next(page, 2)
  await expect.poll(() => marked(page)).toEqual(['Sheet 7 talks about cells.'])
  await expect(pageBox(page, 6)).toBeInViewport()
})

test('following waits for 5 s after the reader scrolls', async ({ page }) => {
  await page.clock.install()
  await page.emulateMedia({ reducedMotion: 'reduce' }) // instant scrolling, so a wrong scroll shows at once
  await page.goto('./?engine=fake')
  await open(page, asFile('long.pdf', await longPdf(12)))
  await layerReady(page, 0)
  const end = await nextScrollEnd(page)
  await page.mouse.move(600, 400)
  await page.mouse.wheel(0, 300)
  await end.evaluate((e) => e.done.then(() => {}))
  const y = await page.evaluate(() => scrollY)
  await next(page, 6)
  await expect.poll(() => reading(page)).toBe('Sheet 7 talks about cells.')
  expect(await page.evaluate(() => scrollY)).toBe(y)
  await page.clock.fastForward(5100)
  await next(page, 1)
  await expect(pageBox(page, 7)).toBeInViewport()
})

test('scanned pdf shows message and still shows the page', async ({ page }) => {
  await page.goto('./?engine=fake')
  await open(page, fixture('scanned.pdf'))
  await expect(page.getByRole('alert')).toHaveText(COPY.scanned)
  await expect(pageBox(page, 0)).toBeVisible()
  await expect(page.getByRole('region', { name: 'Player' })).toHaveCount(0) // nothing to read
})

test('locked pdf shows message', async ({ page }) => {
  await page.goto('./?engine=fake')
  await open(page, fixture('locked.pdf'))
  await expect(page.getByRole('alert')).toHaveText(COPY.locked)
})

test('corrupt pdf shows message, then notes.pdf loads fine', async ({ page }) => {
  await page.goto('./?engine=fake')
  await open(page, fixture('corrupt.pdf'))
  await expect(page.getByRole('alert')).toHaveText(COPY.corrupt)
  await open(page, fixture('notes.pdf'))
  await expect(pageBox(page, 0)).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

const drop = (page: Page, name: string, type: string) =>
  page.evaluate(([n, t]) => {
    const dt = new DataTransfer()
    dt.items.add(new File(['hello'], n, { type: t }))
    document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
  }, [name, type])

test('dropping a file that is not a PDF shows the corrupt message and keeps the open document', async ({ page }) => {
  await page.goto('./?engine=fake')
  await drop(page, 'photo.png', 'image/png')
  await expect(page.getByRole('alert')).toHaveText(COPY.corrupt)
  await open(page, fixture('notes.pdf'))
  await layerReady(page, 0)
  await drop(page, 'letter.pdf', 'application/pdf')
  await expect(page.getByRole('alert')).toContainText(COPY.corrupt)
  await expect(pageBox(page, 2)).toBeAttached()
})

test('a second file replaces the first', async ({ page }) => {
  await openNotes(page)
  await clickDivides(page)
  await open(page, asFile('long.pdf', await longPdf(2)))
  await expect(page.locator('[data-testid^=page-]')).toHaveCount(2)
  await layerReady(page, 0)
  await expect(page.getByText('long.pdf')).toBeVisible()
  await expect.poll(() => page.workers().length).toBe(1) // the first document was released
  expect(await reading(page)).toBeUndefined()
  expect(await marked(page)).toEqual([])
  expect(await page.evaluate(() => scrollY)).toBe(0)
  await clickAt(page, 0, 80, 187)
  expect(await reading(page)).toBe('Sheet 1 talks about cells.')
})

test('a slow first load does not overwrite a newer one', async ({ page }) => {
  await page.addInitScript(() => {
    const original = File.prototype.arrayBuffer
    File.prototype.arrayBuffer = async function () {
      if (this.name === 'slow.pdf') await new Promise<void>((r) => ((window as unknown as { release: () => void }).release = r))
      return original.call(this)
    }
  })
  await page.goto('./?engine=fake')
  await open(page, asFile('slow.pdf', await longPdf(5)))
  await expect(page.getByRole('status')).toContainText('slow.pdf')
  await open(page, fixture('notes.pdf'))
  await expect(page.locator('[data-testid^=page-]')).toHaveCount(3)
  const workers = page.workers().length
  await page.evaluate(() => (window as unknown as { release: () => void }).release())
  // The late document is opened and then thrown away: its worker comes and goes.
  await expect.poll(() => page.workers().length).toBe(workers)
  await page.waitForTimeout(500)
  await expect(page.locator('[data-testid^=page-]')).toHaveCount(3)
  expect(page.workers().length).toBe(workers)
  await expect(page.getByText('notes.pdf')).toBeVisible()
})

test('the drop zone works by keyboard', async ({ page }) => {
  // Listening starts in the background, so begin before loading; a key press right after it can win the race.
  const chooser = page.waitForEvent('filechooser')
  await page.goto('./')
  await page.keyboard.press('Tab')
  const zone = page.getByRole('button', { name: /choose a pdf/i })
  await expect(zone).toBeFocused()
  await page.keyboard.press('Enter')
  await (await chooser).setFiles(fixture('notes.pdf'))
  await expect(pageBox(page, 0)).toBeVisible()
  await expect(page.getByRole('heading', { name: 'notes.pdf' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Download MP3' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Open another' })).toBeFocused()
})

test('opening a file with the mouse shows no focus ring', async ({ page }) => {
  const chooser = page.waitForEvent('filechooser')
  await page.goto('./')
  await page.getByRole('button', { name: /choose a pdf/i }).click()
  await (await chooser).setFiles(fixture('notes.pdf'))
  const name = page.getByRole('heading', { name: 'notes.pdf' })
  await expect(name).toBeFocused()
  await expect(name).toHaveCSS('outline-style', 'none')
})

test('no horizontal scroll on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 })
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  await page.goto('./?engine=fake')
  expect(await overflow()).toBeLessThanOrEqual(0) // less where room is kept for a scrollbar
  await open(page, asFile(`${'a-very-long-file-name-'.repeat(6)}.pdf`, await mixedPdf()))
  await layerReady(page, 0)
  expect(await overflow()).toBeLessThanOrEqual(0) // less where room is kept for a scrollbar
})

test('only the app itself is contacted, and pdf.js extras load only when needed', async ({ page, baseURL }) => {
  const urls: string[] = []
  const bad: string[] = []
  page.on('request', (r) => urls.push(r.url()))
  page.on('response', (r) => r.status() >= 400 && bad.push(r.url()))
  page.on('requestfailed', (r) => bad.push(r.url()))
  const extras = () => urls.filter((u) => u.includes('/pdfjs/'))

  await openNotes(page)
  await clickDivides(page)
  expect(extras()).toEqual([])
  await open(page, asFile('fonts.pdf', await nonEmbeddedFontsPdf()))
  await expect.poll(() => extras().some((u) => u.endsWith('/pdfjs/standard_fonts/FoxitDingbats.pfb'))).toBe(true)
  await expect.poll(() => extras().some((u) => u.endsWith('/pdfjs/cmaps/UniJIS-UCS2-H.bcmap'))).toBe(true)

  const origin = new URL(baseURL!).origin
  expect(urls.filter((u) => !u.startsWith('blob:') && !u.startsWith('data:') && new URL(u).origin !== origin)).toEqual([])
  expect(bad).toEqual([])
})
