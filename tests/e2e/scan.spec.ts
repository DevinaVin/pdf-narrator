import { expect, test } from '@playwright/test'
import { asFile, SCANNED, scannedPdf } from './pdfs'
import { button, markedWord, openNotes, play, reading, spoken, watchAudio } from './reader'

test.beforeEach(({ page }) => watchAudio(page))

test('scanned pages are recognised on the device, and read from the clicked word', async ({ page, baseURL }) => {
  const elsewhere: string[] = []
  page.on('request', (r) => /^http/.test(r.url()) && !r.url().startsWith(baseURL!) && elsewhere.push(r.url()))
  await page.goto('./?engine=fake')
  const file = asFile('book.pdf', await scannedPdf(page))
  await page.locator('input[type=file]').setInputFiles(file)
  await expect(page.getByText(/Recognising the text in scanned pages: \d of 4/)).toBeVisible()
  await expect(button(page, 'Download MP3')).toBeEnabled({ timeout: 30_000 })
  await expect(page.getByText(/Recognising/)).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
  for (const [n, word, sentence] of [[0, 'decade', SCANNED[0][0]], [1, 'sideways.', SCANNED[1][0]]] as const) {
    const at = page.getByTestId(`page-${n}`).locator('[data-item]', { hasText: new RegExp(`^${word}$`) })
    await at.scrollIntoViewIfNeeded()
    // The word's box has to lie over its picture: the line is 600 of 2200 down, or a little above.
    const [box, sheet] = [(await at.boundingBox())!, (await page.getByTestId(`page-${n}`).boundingBox())!]
    expect((box.y + box.height / 2 - sheet.y) / sheet.height).toBeCloseTo(587 / 2200, 1)
    await at.click()
    await expect.poll(() => markedWord(page)).toBe(word)
    expect(await reading(page)).toBe(sentence)
  }
  expect(elsewhere).toEqual([])
})

test('reading starts before all pages are recognised, and misses and repeats nothing', async ({ page }) => {
  await page.goto('./?engine=fake')
  await page.locator('input[type=file]').setInputFiles(asFile('book.pdf', await scannedPdf(page)))
  await play(page)
  await expect.poll(() => spoken(page), { timeout: 40_000 }).toEqual(SCANNED.flat())
})

test('a typed page can be read at once, and an MP3 waits for the scanned ones', async ({ page }) => {
  let goOn = () => {}
  const held = new Promise<void>((resolve) => (goOn = resolve))
  await page.route(/traineddata/, async (route) => {
    await held
    await route.continue()
  })
  await page.goto('./?engine=fake')
  await page.locator('input[type=file]').setInputFiles(asFile('book.pdf', await scannedPdf(page, 'This page was typed.')))
  await expect(button(page, 'Download MP3')).toBeDisabled()
  await play(page)
  await expect.poll(() => spoken(page)).toEqual(['This page was typed.'])
  goOn()
  await expect(button(page, 'Download MP3')).toBeEnabled({ timeout: 30_000 })
})

test('opening another PDF stops the recognition', async ({ page }) => {
  await openNotes(page)
  const file = asFile('book.pdf', await scannedPdf(page))
  await page.locator('input[type=file]').setInputFiles(file)
  await expect(page.getByText(/Recognising/)).toBeVisible()
  await page.locator('input[type=file]').setInputFiles('tests/fixtures/notes.pdf')
  await expect(page.locator('.top-name')).toHaveText('notes.pdf')
  await expect(page.getByText(/Recognising/)).toHaveCount(0)
  await expect(button(page, 'Download MP3')).toBeEnabled()
})

test('says so when the recognition cannot be loaded', async ({ page }) => {
  await page.route(/\/scan\//, (route) => route.abort())
  await page.goto('./?engine=fake')
  await page.locator('input[type=file]').setInputFiles(asFile('book.pdf', await scannedPdf(page)))
  await expect(page.getByRole('alert')).toContainText("couldn't be recognised")
})
