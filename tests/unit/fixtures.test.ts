import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { getDocument, InvalidPDFException } from 'pdfjs-dist/legacy/build/pdf.mjs'

const load = async (name: string) =>
  new Uint8Array(await readFile(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url))))

// pdf.js NFKC-normalises text by default, which would turn U+FB01 into "fi".
// The fixtures must hold the real ligature, so read the raw text.
const open = (data: Uint8Array, password?: string) => getDocument({ data, password, verbosity: 0 }).promise

interface Item { str: string; y: number }

async function pageLines(name: string) {
  const pdf = await open(await load(name))
  const out: { lines: string[]; items: Item[]; height: number }[] = []
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n)
    const { items } = await page.getTextContent({ disableNormalization: true })
    const mapped: Item[] = []
    for (const i of items) {
      if ('str' in i && i.str.trim() !== '') mapped.push({ str: i.str, y: i.transform[5] })
    }
    out.push({ lines: mapped.map((i) => i.str), items: mapped, height: page.view[3] })
  }
  return { numPages: pdf.numPages, pages: out }
}

describe('fixtures', () => {
  it('notes.pdf has 3 pages with a header and page-number footer on each', async () => {
    const { numPages, pages } = await pageLines('notes.pdf')
    expect(numPages).toBe(3)
    pages.forEach((p, i) => {
      expect(p.lines).toContain('Biology Notes')
      expect(p.lines).toContain(`Page ${i + 1}`)
    })
  })

  it('notes.pdf keeps header/footer in the 8% bands and body text outside them', async () => {
    const { pages } = await pageLines('notes.pdf')
    for (const p of pages) {
      for (const it of p.items) {
        const inBand = it.y > p.height * 0.92 || it.y < p.height * 0.08
        const isFurniture = it.str === 'Biology Notes' || /^Page \d$/.test(it.str)
        expect(inBand, it.str).toBe(isFurniture)
      }
    }
  })

  it('notes.pdf carries the sentence across the page break and the odd characters', async () => {
    const { pages } = await pageLines('notes.pdf')
    const body = pages.map((p) => p.lines.filter((l) => l !== 'Biology Notes' && !/^Page \d$/.test(l)))
    expect(body[0].at(-1)).toBe('The cell')
    expect(body[1][0]).toBe('divides fast.')
    expect(body[0]).toContain('A cell stores genetic informa-')
    expect(body[0]).toContain('tion in its nucleus.')
    expect(body[0].some((l) => l.includes('\uFB01rst'))).toBe(true)
    expect(body[0].some((l) => l.startsWith('\u2022 '))).toBe(true)
  })

  it('locked.pdf needs a password', async () => {
    await expect(open(await load('locked.pdf'))).rejects.toMatchObject({ name: 'PasswordException' })
  })

  it('locked.pdf opens with the user password', async () => {
    const pdf = await open(await load('locked.pdf'), 'narrator')
    expect(pdf.numPages).toBe(3)
  })

  it('corrupt.pdf is rejected as an invalid PDF', async () => {
    await expect(open(await load('corrupt.pdf'))).rejects.toBeInstanceOf(InvalidPDFException)
  })

  it('scanned.pdf has one page and no text', async () => {
    const { numPages, pages } = await pageLines('scanned.pdf')
    expect(numPages).toBe(1)
    expect(pages[0].items).toEqual([])
  })
})
