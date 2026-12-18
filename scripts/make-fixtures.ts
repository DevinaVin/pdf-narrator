// Generates tests/fixtures/*.pdf. Run with `npm run fixtures`.
//
// Font: notes.pdf embeds DejaVu Sans (npm package `dejavu-fonts-ttf`, a dev
// dependency) through @pdf-lib/fontkit. The 14 standard PDF fonts cannot encode
// the "ﬁ" ligature (U+FB01) or "•" reliably as extractable text. DejaVu is
// free to embed and redistribute: Bitstream Vera license plus public-domain
// changes, see node_modules/dejavu-fonts-ttf/LICENSE.
//
// locked.pdf: pdf-lib cannot encrypt, so the finished notes.pdf is re-loaded
// and encrypted with @cantoo/pdf-lib (an API-compatible pdf-lib fork with
// AES-256 encryption). The user password is "narrator"; tests open the file
// without it and expect pdf.js to raise PasswordException.
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { PDFDocument, rgb } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import { PDFDocument as EncryptablePDFDocument } from '@cantoo/pdf-lib'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'tests', 'fixtures')

const PAGE_W = 612
const PAGE_H = 792
// Fixed so regenerating produces identical bytes (pdf-lib otherwise stamps the current time).
const FIXED_DATE = new Date('2026-01-01T00:00:00Z')

function pin(doc: PDFDocument) {
  doc.setCreationDate(FIXED_DATE)
  doc.setModificationDate(FIXED_DATE)
  doc.setProducer('pdf-narrator fixtures')
  doc.setCreator('pdf-narrator fixtures')
}

const BAND = PAGE_H * 0.08 // top and bottom 8% are reserved for header/footer

// Body lines per page. Breaks are deliberately uneven, as in real documents.
const pages: string[][] = [
  [
    'Biology notes cover how living things grow and',
    'change. Cells are the basic unit of life, and every',
    'organism is made of one or more of them. The \uFB01rst',
    'scientists to see cells used simple microscopes.',
    'A cell stores genetic informa-',
    'tion in its nucleus.',
    '\u2022 Mitochondria release energy',
    '\u2022 The membrane controls what enters and leaves',
    'The cell',
  ],
  [
    'divides fast.',
    'When conditions are good, it can split in',
    'under an hour. Plants and animals both grow',
    'this way.',
    '\u2022 Ribosomes build proteins',
  ],
  [
    'Summary: cells are small, busy and',
    'surprisingly well organised.',
  ],
]

async function makeNotes(): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false })
  pin(doc)
  doc.registerFontkit(fontkit)
  const fontBytes = await readFile(join(root, 'node_modules/dejavu-fonts-ttf/ttf/DejaVuSans.ttf'))
  const font = await doc.embedFont(fontBytes, { subset: true })
  const size = 12
  const lineHeight = 18
  const bodyTop = PAGE_H - BAND - 40

  pages.forEach((lines, i) => {
    const page = doc.addPage([PAGE_W, PAGE_H])
    page.drawText('Biology Notes', { x: 72, y: PAGE_H - 36, size: 10, font })
    page.drawText(`Page ${i + 1}`, { x: 72, y: 30, size: 10, font })
    lines.forEach((line, n) => {
      page.drawText(line, { x: 72, y: bodyTop - n * lineHeight, size, font })
    })
    const lastY = bodyTop - (lines.length - 1) * lineHeight
    if (lastY < BAND || bodyTop > PAGE_H - BAND) throw new Error('body text left the body band')
  })
  return doc.save()
}

async function makeScanned(): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false })
  pin(doc)
  const page = doc.addPage([PAGE_W, PAGE_H])
  page.drawRectangle({ x: 72, y: 72, width: PAGE_W - 144, height: PAGE_H - 144, color: rgb(0.85, 0.85, 0.85) })
  return doc.save()
}

async function makeLocked(notes: Uint8Array): Promise<Uint8Array> {
  const doc = await EncryptablePDFDocument.load(notes)
  doc.encrypt({ userPassword: 'narrator', ownerPassword: 'narrator-owner', algorithm: 'AES-256' })
  return doc.save()
}

await mkdir(outDir, { recursive: true })
const notes = await makeNotes()
await writeFile(join(outDir, 'notes.pdf'), notes)
await writeFile(join(outDir, 'scanned.pdf'), await makeScanned())
await writeFile(join(outDir, 'locked.pdf'), await makeLocked(notes))
await writeFile(join(outDir, 'corrupt.pdf'), '%PDF-1.7 garbage')
console.log('fixtures written to', outDir)
