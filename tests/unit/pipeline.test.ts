import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { loadDocText, extractPages, wordAt, PdfError } from '../../src/text'
import { spokenText } from './helpers'

const load = async (name: string) => {
  const b = await readFile(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)))
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
}

describe('notes.pdf through pdf.js', () => {
  it('reads the document as clean sentences', async () => {
    const { text } = await loadDocText(await load('notes.pdf'))
    expect(text.pageCount).toBe(3)
    expect(text.skippedLines).toBe(6)
    const spoken = text.sentences.map(spokenText)
    expect(spoken.join(' ')).not.toContain('Biology Notes')
    expect(spoken.join(' ')).not.toMatch(/Page \d/)
    expect(spoken.filter((s) => s.includes('information'))).toHaveLength(1)
    expect(spoken.join(' ')).toContain('The first scientists')
    expect(spoken).toContain('Mitochondria release energy')
    expect(spoken).toContain('Ribosomes build proteins')
    expect(spoken).toContain('Summary: cells are small, busy and surprisingly well organised.')
    expect(spoken.filter((s) => s === 'The cell divides fast.')).toHaveLength(1)
    expect(spoken).toContain('The membrane controls what enters and leaves')
    expect(spoken.join(' ')).not.toContain('\u2022')
  })

  it('highlights line up: refs point at the original text, ligature included', async () => {
    const { text, pages } = await loadDocText(await load('notes.pdf'))
    const word = text.sentences.flatMap((s) => s.words).find((w) => w.spoken === 'first')!
    const r = word.refs[0]
    expect(pages[r.page].items[r.item].str.slice(r.start, r.end)).toBe('\uFB01rst')
    const pos = wordAt(text, { page: r.page, item: r.item, offset: r.start })!
    expect(text.sentences[pos.s].words[pos.w]).toBe(word)
  })

  it('keeps one RawItem per pdf.js text item, empty ones included', async () => {
    const { pages } = await loadDocText(await load('notes.pdf'))
    const content = pages[0].textContent!
    const strItems = content.items.filter((i) => 'str' in i)
    expect(pages[0].items).toHaveLength(strItems.length)
    expect(pages[0].items.some((i) => i.str === '')).toBe(true)
  })

  it('keeps all headers when asked', async () => {
    const { text } = await loadDocText(await load('notes.pdf'), { skipHeaders: false })
    expect(text.skippedLines).toBe(0)
    expect(text.sentences.map(spokenText).join(' ')).toContain('Biology Notes')
  })

  it('leaves the caller buffer intact', async () => {
    const buf = await load('notes.pdf')
    const size = buf.byteLength
    await extractPages(buf)
    expect(buf.byteLength).toBe(size)
  })
})

describe('error and edge fixtures', () => {
  it('rejects a locked file with code password, and opens with the password', async () => {
    await expect(extractPages(await load('locked.pdf'))).rejects.toMatchObject({ name: 'PdfError', code: 'password' })
    await expect(extractPages(await load('locked.pdf'), { password: 'wrong' })).rejects.toMatchObject({ code: 'password' })
    const { pages } = await extractPages(await load('locked.pdf'), { password: 'narrator' })
    expect(pages).toHaveLength(3)
  })

  it('rejects a corrupt file with code corrupt', async () => {
    const err = await extractPages(await load('corrupt.pdf')).catch((e) => e)
    expect(err).toBeInstanceOf(PdfError)
    expect(err.code).toBe('corrupt')
  })

  it('gives no sentences for a scanned file', async () => {
    const { text } = await loadDocText(await load('scanned.pdf'))
    expect(text.sentences).toHaveLength(0)
    expect(text.pageCount).toBe(1)
  })
})
