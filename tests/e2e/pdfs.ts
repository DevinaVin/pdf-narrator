import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { degrees, PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib'
import type { Page } from '@playwright/test'
import fontkit from '@pdf-lib/fontkit'

export const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url))

export const asFile = (name: string, bytes: Uint8Array) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) })

const dejavu = () => readFile(fileURLToPath(new URL('../../node_modules/dejavu-fonts-ttf/ttf/DejaVuSans.ttf', import.meta.url)))

/** Where each word of a line drawn in DejaVu Sans really sits on the page, worked out from the font, not from the app. */
export async function wordCentres(line: string, x: number, size: number) {
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  const font = await doc.embedFont(await dejavu())
  return [...line.matchAll(/\S+/g)].map((m) => {
    const left = font.widthOfTextAtSize(line.slice(0, m.index), size)
    const right = font.widthOfTextAtSize(line.slice(0, m.index + m[0].length), size)
    return { word: m[0], x: x + (left + right) / 2 }
  })
}

/** `count` pages with one sentence each, "Page number N talks about cells.", at y=600. */
export async function longPdf(count: number) {
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  const font = await doc.embedFont(await dejavu(), { subset: true })
  for (let n = 1; n <= count; n++) doc.addPage([612, 792]).drawText(`Sheet ${n} talks about cells.`, { x: 72, y: 600, size: 14, font })
  return doc.save()
}

/** Portrait, wide, and one page per rotation, all reading "Alpha beta gamma." in displayed orientation at (80, 100) from the top left. */
export const MIXED = [
  { width: 612, height: 792, rotate: 0 },
  { width: 960, height: 540, rotate: 0 },
  { width: 612, height: 792, rotate: 90 },
  { width: 612, height: 792, rotate: 180 },
  { width: 500, height: 700, rotate: 270 },
]
export async function mixedPdf() {
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  const font = await doc.embedFont(await dejavu(), { subset: true })
  for (const { width: w, height: h, rotate } of MIXED) {
    const page = doc.addPage([w, h])
    page.setRotation(degrees(rotate))
    const [x, y] = { 0: [80, h - 100], 90: [100, 80], 180: [w - 80, 100], 270: [w - 100, h - 80] }[rotate]!
    page.drawText('Alpha beta gamma.', { x, y, size: 20, font, rotate: degrees(rotate) })
  }
  return doc.save()
}

/** Text in fonts that are not embedded: one that needs a bundled font file and one that needs a bundled cMap. */
export async function nonEmbeddedFontsPdf() {
  const doc = await PDFDocument.create()
  const page = doc.addPage([612, 792])
  page.drawText('\u2714\u2708', { x: 72, y: 700, size: 24, font: await doc.embedFont(StandardFonts.ZapfDingbats) })
  const descriptor = doc.context.register(doc.context.obj({
    Type: 'FontDescriptor', FontName: 'HeiseiMin-W3', Flags: 4, FontBBox: [0, -200, 1000, 900],
    ItalicAngle: 0, Ascent: 900, Descent: -200, CapHeight: 700, StemV: 80,
  }))
  const descendant = doc.context.register(doc.context.obj({
    Type: 'Font', Subtype: 'CIDFontType0', BaseFont: 'HeiseiMin-W3', FontDescriptor: descriptor, DW: 1000,
    CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Japan1'), Supplement: 2 },
  }))
  const font = doc.context.register(doc.context.obj({
    Type: 'Font', Subtype: 'Type0', BaseFont: 'HeiseiMin-W3', Encoding: 'UniJIS-UCS2-H', DescendantFonts: [descendant],
  }))
  page.node.setFontDictionary(PDFName.of('Jp'), font)
  const stream = doc.context.register(doc.context.stream('BT /Jp 24 Tf 72 600 Td <65E5672C> Tj ET'))
  page.node.addContentStream(stream)
  return doc.save()
}

/** One page per pair, in points: `pitch` between the lines of the left column, and how far below the middle line's baseline the test clicks. */
export const COLUMNS = [18, 22, 26].flatMap((pitch) => [6, 10, 14].map((below) => ({ pitch, below })))
/** Baseline of the middle left line, from the top. */
export const COLUMN_LINE = 300
/**
 * Two columns of 10 pt text, the right one starting at x=318. Its lines are shifted so that one is level with the click.
 * The left column ends with a short line, "lefty ends.", which also has a level line beside it.
 */
export async function columnsPdf() {
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  const font = await doc.embedFont(await dejavu(), { subset: true })
  for (const { pitch, below } of COLUMNS) {
    const page = doc.addPage([612, 792])
    const put = (text: string, x: number, fromTop: number) => page.drawText(text, { x, y: 792 - fromTop, size: 10, font })
    for (let i = -4; i <= 4; i++) {
      put('lefta leftb leftc leftd lefte leftf leftg lefth', 54, COLUMN_LINE + i * pitch)
      put('righta rightb rightc rightd righte rightf', 318, COLUMN_LINE + below + 3 + i * pitch)
    }
    put('lefty ends.', 54, COLUMN_LINE + 5 * pitch)
    put('righta rightb rightc', 318, COLUMN_LINE + 5 * pitch)
  }
  return doc.save()
}

export const FOOTER = (n: number) => `Sheet ${n} of a small book about cells, with a footer that is long enough to be read for several seconds without an end`
/** Three pages of one sentence each, and a repeated footer that comes last. */
export async function footersPdf() {
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  const font = await doc.embedFont(await dejavu(), { subset: true })
  for (let n = 1; n <= 3; n++) {
    const page = doc.addPage([612, 792])
    page.drawText(`Page number ${n} has text.`, { x: 72, y: 600, size: 14, font })
    page.drawText(FOOTER(n), { x: 30, y: 30, size: 8, font })
  }
  return doc.save()
}

export const STAMP = 'Scanned by a free app that puts this long line at the bottom of each page it makes, unless somebody pays for it'
/** Three scanned pages: the only text is the stamp of the scanner and a page number. */
export async function stampsPdf() {
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  const font = await doc.embedFont(await dejavu(), { subset: true })
  for (let n = 1; n <= 3; n++) {
    const page = doc.addPage([612, 792])
    page.drawText(STAMP, { x: 30, y: 30, size: 8, font })
    page.drawText(String(n), { x: 300, y: 760, size: 10, font })
  }
  return doc.save()
}

export const SCANNED = [
  ['The preface was written over a decade of teaching.', 'Every student should know the core topics.'],
  ['This page was put in the scanner sideways.', 'It can still be clicked.'],
  [],
  ['The last page closes the book.', 'Nothing comes after it.'],
]
/** Pictures of printed pages, as a scanner makes them: no text in the file. The second is rotated, the third is empty. `typed` adds a page with real text. */
export async function scannedPdf(page: Page, typed?: string) {
  const pictures = await page.evaluate((pages) => pages.map((lines, n) => {
    const canvas = document.createElement('canvas')
    const sideways = n === 1
    ;[canvas.width, canvas.height] = sideways ? [2200, 1700] : [1700, 2200]
    const c = canvas.getContext('2d')!
    c.fillStyle = '#fdfcf8'
    c.fillRect(0, 0, canvas.width, canvas.height)
    if (sideways) {
      c.translate(0, 1700) // the PDF turns it back
      c.rotate(-Math.PI / 2)
    }
    c.fillStyle = '#1a1a1a'
    c.font = '44px serif'
    lines.forEach((line, i) => c.fillText(line, 200, 600 + i * 70))
    return canvas.toDataURL('image/png')
  }), SCANNED)
  const doc = await PDFDocument.create()
  for (const [n, picture] of pictures.entries()) {
    const size: [number, number] = n === 1 ? [792, 612] : [612, 792]
    const sheet = doc.addPage(size)
    sheet.drawImage(await doc.embedPng(picture), { x: 0, y: 0, width: size[0], height: size[1] })
    if (n === 1) sheet.setRotation(degrees(90))
  }
  if (typed) doc.addPage([612, 792]).drawText(typed, { x: 72, y: 500, size: 14, font: await doc.embedFont(StandardFonts.Helvetica) })
  return doc.save()
}
