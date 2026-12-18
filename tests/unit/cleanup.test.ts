import { describe, expect, it } from 'vitest'
import { cleanupPages, lineText } from '../../src/text/cleanup'
import { item, page } from './helpers'
import type { RawPage } from '../../src/text/types'

const withFurniture = (n: number, header = 'Biology Notes') =>
  Array.from({ length: n }, (_, i) =>
    page(i, [{ str: header, y: 756 }, `Body text of page ${i + 1}`, { str: String(i + 1), y: 30 }]),
  )

const texts = (pages: RawPage[], skipHeaders = true) => {
  const r = cleanupPages(pages, { skipHeaders })
  return { ...r, texts: r.lines.map((l) => lineText(l.parts)) }
}

describe('cleanupPages', () => {
  it('skips repeated header and page numbers', () => {
    const r = texts(withFurniture(4))
    expect(r.texts.some((t) => t.includes('Biology Notes'))).toBe(false)
    expect(r.texts).toEqual([1, 2, 3, 4].map((n) => `Body text of page ${n}`))
    expect(r.skippedLines).toBe(8)
  })

  it('keeps headers when skipHeaders is false', () => {
    const r = texts(withFurniture(4), false)
    expect(r.skippedLines).toBe(0)
    expect(r.texts).toHaveLength(12)
  })

  it('treats digits as wildcards when matching repeated text', () => {
    const pages = [0, 1, 2].map((i) => page(i, [{ str: `Page ${i + 1} of 3 - Notes`, y: 30 }, 'Body']))
    expect(texts(pages).skippedLines).toBe(3)
  })

  it('needs repeated text on at least 3 pages and half of all pages', () => {
    const two = texts(withFurniture(2).map((p) => ({ ...p, items: p.items.filter((i) => !/^\d$/.test(i.str)) })))
    expect(two.texts).toContain('Biology Notes') // only 2 pages
    const many = withFurniture(8)
    many.forEach((p, i) => {
      if (i >= 3) p.items[0] = item(`Other ${i}`, 756)
    })
    expect(texts(many).texts.filter((t) => t === 'Biology Notes')).toHaveLength(3) // 3 of 8 pages
    const half = withFurniture(6)
    half.forEach((p, i) => {
      if (i >= 3) p.items[0] = item(`Other ${i}`, 756)
    })
    expect(texts(half).texts.filter((t) => t === 'Biology Notes')).toHaveLength(0) // exactly 50%
  })

  it('skips a lone page number even on a one-page document', () => {
    const r = texts([page(0, ['Hello there.', { str: '12', y: 30 }])])
    expect(r.texts).toEqual(['Hello there.'])
    expect(r.skippedLines).toBe(1)
  })

  it('does not skip repeated text or numbers in the body', () => {
    const pages = [0, 1, 2, 3].map((i) => page(i, ['Same line', '7']))
    expect(texts(pages).skippedLines).toBe(0)
  })

  it('finds the bands on pages whose viewBox does not start at 0', () => {
    const pages = [0, 1, 2].map((i) =>
      page(i, [{ str: 'Header', y: 1000 + 756 }, 'Body'.padEnd(5, 'x'), { str: 'Footer', y: 1000 + 30 }].map((e) =>
        typeof e === 'string' ? { str: e, y: 1000 + 400 } : e,
      ), { bottom: 1000 }),
    )
    const r = texts(pages)
    expect(r.texts).toEqual(['Bodyx', 'Bodyx', 'Bodyx'])
    expect(r.skippedLines).toBe(6)
  })

  it('splits lines on hasEOL and on a y change over half the height', () => {
    const p = page(0, [
      { str: 'one', y: 700, hasEOL: false },
      { str: 'two', y: 700 + 5, x: 120, hasEOL: false }, // within 0.5 * 12: same line
      { str: 'three', y: 700 - 8, hasEOL: false }, // beyond: new line
      { str: 'four', y: 700 - 8, x: 120, hasEOL: true },
      { str: 'five', y: 700 - 8 }, // hasEOL on previous item: new line
    ])
    expect(texts([p]).texts).toEqual(['one two', 'three four', 'five'])
  })

  it('glues items that touch and separates items with a gap or a space', () => {
    const p = page(0, [
      { str: 'inform', y: 700, x: 72, hasEOL: false }, // width 36 -> ends at 108
      { str: 'ation', y: 700, x: 108, hasEOL: false }, // touches
      { str: 'is', y: 700, x: 150, hasEOL: false }, // clear gap
      { str: ' fun', y: 700, x: 162, hasEOL: true }, // leading space
    ])
    const [line] = cleanupPages([p], { skipHeaders: false }).lines
    expect(line.parts.map((x) => x.joinsPrev)).toEqual([false, true, false, false])
    expect(lineText(line.parts)).toBe('information is fun')
  })

  it('records the baseline gap to the next kept line on the same page only', () => {
    const p0 = page(0, ['a', 'b', { str: 'c', y: 700 - 18 * 2 - 30 }])
    const p1 = page(1, ['d'])
    const { lines } = cleanupPages([p0, p1], { skipHeaders: false })
    expect(lines.map((l) => l.gapAfter)).toEqual([1.5, (18 + 30) / 12, 0, 0])
  })

  it('ignores blank lines and empty items', () => {
    const p = page(0, ['   ', 'text'])
    p.items.splice(1, 0, item('', 650))
    expect(texts([p]).texts).toEqual(['text'])
  })
})
