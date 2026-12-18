import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { degrees, PDFDocument } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import { classifyError, loadDocText } from '../../src/text'
import { spokenText } from './helpers'

async function rotatedPdf(rotation: 90 | 180 | 270): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  const font = await doc.embedFont(await readFile(fileURLToPath(new URL('../../node_modules/dejavu-fonts-ttf/ttf/DejaVuSans.ttf', import.meta.url))))
  const page = doc.addPage([612, 792])
  page.setRotation(degrees(rotation))
  // Displayed (x', y') for a /Rotate 90 page: u = 612 - y', v = x'. Text runs up the unrotated page.
  const put = (text: string, dx: number, dy: number) => page.drawText(text, { x: 612 - dy, y: dx, size: 12, font, rotate: degrees(90) })
  put('Cells are small and busy', 40, 400)
  put('and keep dividing.', 40, 382)
  put('42', 40, 300)
  const bytes = await doc.save()
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

describe('rotated pages', () => {
  it('4. reads a /Rotate 90 page in its displayed orientation and keeps a mid-body number', async () => {
    const { pages, text } = await loadDocText(await rotatedPdf(90))
    expect(pages[0].height).toBeCloseTo(612)
    const first = pages[0].items.find((i) => i.str.startsWith('Cells'))!
    expect(first.x).toBeCloseTo(40, 0)
    expect(first.y).toBeCloseTo(400, 0)
    expect(first.w).toBeGreaterThan(100)
    expect(text.skippedLines).toBe(0)
    expect(text.sentences.map(spokenText)).toEqual(['Cells are small and busy and keep dividing.', '42'])
  })
})

describe('classifyError', () => {
  it('maps pdf.js exceptions to codes and keeps unknown ones as failed', () => {
    expect(classifyError({ name: 'PasswordException' })).toBe('password')
    expect(classifyError({ name: 'InvalidPDFException' })).toBe('corrupt')
    expect(classifyError({ name: 'FormatError' })).toBe('corrupt')
    expect(classifyError({ name: 'MissingPDFException' })).toBe('corrupt')
    expect(classifyError(new Error('boom'))).toBe('failed')
    expect(classifyError(undefined)).toBe('failed')
  })
})

describe('cancelling', () => {
  it('stops reading pages and releases the document', async () => {
    const pdf = await PDFDocument.create()
    for (let i = 0; i < 30; i++) pdf.addPage()
    const bytes = await pdf.save()
    const { doc } = await loadDocText(bytes.slice().buffer)
    const proto = Object.getPrototypeOf(doc) as typeof doc // pdf.js does not export the class
    await doc.destroy()
    const getPage = vi.spyOn(proto, 'getPage')
    const destroy = vi.spyOn(proto, 'destroy')
    const load = new AbortController()
    getPage.mockImplementationOnce(function (this: typeof doc, n) {
      load.abort()
      return this.getPage(n)
    })
    await expect(loadDocText(bytes.slice().buffer, { signal: load.signal })).rejects.toThrow()
    expect(getPage.mock.calls.length).toBeLessThan(5)
    expect(destroy).toHaveBeenCalledOnce()
    vi.restoreAllMocks()
  })
})
