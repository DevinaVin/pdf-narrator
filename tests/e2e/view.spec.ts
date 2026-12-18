import { expect, test, type Page } from '@playwright/test'
import { asFile, fixture, longPdf, MIXED, mixedPdf, nonEmbeddedFontsPdf, wordCentres } from './pdfs'

type FileArg = Parameters<ReturnType<Page['locator']>['setInputFiles']>[0]

const COPY = {
  scanned: "This PDF looks like a scanned image, so there's no text to read. Scanned PDFs aren't supported yet.",
  locked: 'This PDF is password-protected. Remove the password and try again.',
  corrupt: "Couldn't open this file as a PDF.",
}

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

test('older browsers get the same click and highlight through plain spans', async ({ page }) => {
  await page.addInitScript(() => {
    delete (CSS as { highlights?: unknown }).highlights
    delete (Document.prototype as { caretPositionFromPoint?: unknown }).caretPositionFromPoint
  })
  await openNotes(page)
  expect(await page.evaluate(() => 'highlights' in CSS || 'caretPositionFromPoint' in document)).toBe(false)
  await clickDivides(page)
  await expect(page.locator('.reading')).toHaveText(['The cell', 'divides fast.'])
  await clickAt(page, 0, 85, notesLineY(0))
  await expect(page.locator('.reading')).toHaveText([/^Biology notes/, /^change/])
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
  await openNotes(page)
  await clickDivides(page)
  for (const width of [500, 1100]) {
    await page.setViewportSize({ width, height: 720 })
    await expect.poll(async () => (await pageBox(page, 1).boundingBox())!.width).toBeCloseTo(width === 500 ? 476 : 856.8, -1)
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
    await page.setViewportSize({ width: 1280, height: Math.round(lineTop(6) + 12) })
    await page.mouse.click(box.x + 200, lineTop(6))
    await expect.poll(() => reading(page)).toBe('Mitochondria release energy')
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(50)
    expect(await page.evaluate(() => (window as unknown as { behaviors: unknown[] }).behaviors.at(-1))).toBe(motion === 'reduce' ? 'instant' : 'smooth')
  })
}

test('scanned pdf shows message and still shows the page', async ({ page }) => {
  await page.goto('./?engine=fake')
  await open(page, fixture('scanned.pdf'))
  await expect(page.getByRole('alert')).toHaveText(COPY.scanned)
  await expect(pageBox(page, 0)).toBeVisible()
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
})

test('no horizontal scroll on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 })
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  await page.goto('./?engine=fake')
  expect(await overflow()).toBe(0)
  await open(page, asFile(`${'a-very-long-file-name-'.repeat(6)}.pdf`, await mixedPdf()))
  await layerReady(page, 0)
  expect(await overflow()).toBe(0)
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
