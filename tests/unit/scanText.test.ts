import { describe, expect, it } from 'vitest'
import { PageOrder } from '../../src/scan/order'
import { looksScanned, withScanText, type ScanBlock } from '../../src/scan/scanText'
import { isStart, textOf } from '../../src/text'
import { item, page, sentenceTexts } from './helpers'

/** Lines of words, each letter 10 pixels wide, as the recognition reports them at 2 pixels per unit. */
const blocks = (lines: [string, number][], confidence = 90): ScanBlock[] => [{
  paragraphs: [{
    lines: lines.map(([text, y]) => {
      const words = [...text.matchAll(/\S+/g)].map((m) => ({ text: m[0], confidence, bbox: { x0: 100 + m.index * 10, x1: 100 + (m.index + m[0].length) * 10, y0: y - 20, y1: y + 4 } }))
      const box = { x0: 100, x1: 100 + text.length * 10, y0: y, y1: y }
      return { words, confidence, baseline: box, bbox: box, rowAttributes: { rowHeight: 24 } }
    }),
  }],
}]
const empty = (index = 0) => page(index, [], { width: 612 })
const read = (b: ScanBlock[], rotate = 0) => withScanText(empty(), b, 2, rotate, [0, 0, 612, 792])

describe('text of scanned pages', () => {
  it('is wanted where there is nothing but a stamp and a page number', () => {
    expect(looksScanned(empty())).toBe(true)
    expect(looksScanned(page(0, [{ str: 'Scanned by an app', y: 20 }, { str: '3', y: 780 }]))).toBe(true)
    expect(looksScanned(page(0, ['Real text']))).toBe(false)
  })

  it('becomes sentences, with words split across lines put together', () => {
    const found = read(blocks([['Cells are the basic unit of life and or-', 400], ['ganisms are made of them. They grow.', 436]]))!
    expect(sentenceTexts(textOf([found], { skipHeaders: true }))).toEqual(['Cells are the basic unit of life and organisms are made of them.', 'They grow.'])
  })

  it('puts each word where it is in the picture', () => {
    const found = read(blocks([['Alpha beta', 400]]))!
    expect(found.items.map((i) => i.str)).toEqual(['Alpha', ' ', 'beta'])
    expect(found.items[2]).toMatchObject({ x: 80, y: 592, w: 20, h: 12 })
    expect(found.textContent!.items).toHaveLength(3)
  })

  it.each([[0, [80, 592]], [90, [200, 80]], [180, [532, 200]], [270, [592, 532]]])('turns with a page rotated by %i', (rotate, at) => {
    const box = rotate % 180 ? [0, 0, 792, 612] : [0, 0, 612, 792]
    const found = withScanText(empty(), blocks([['Alpha beta', 400]]), 2, rotate, box)!
    expect((found.textContent!.items[2] as { transform: number[] }).transform.slice(4)).toEqual(at)
  })

  it('leaves out what is most likely a drawing', () => {
    expect(read(blocks([['wq zx', 400]], 20))).toBeNull()
    expect(read(blocks([['| ~ ....', 400]]))).toBeNull()
  })
})

it('skips running titles and page numbers of scans, however unevenly they sit', () => {
  const scans = ['one', 'two', 'three'].map((n, i) => page(i, [
    { str: i === 1 ? '2. Tue LINEAR MODEL' : '2. THE LINEAR MODEL', y: 720 - i * 5 },
    { str: `Sheet ${n} is read.`, y: 500 }, { str: `| ${i + 7} |`, y: 90 + i * 4 },
  ], { scanned: true }))
  const all = textOf(scans, { skipHeaders: true })
  expect(sentenceTexts(all)).toEqual(['Sheet one is read.', 'Sheet two is read.', 'Sheet three is read.'])
  expect(sentenceTexts(textOf(scans, { skipHeaders: false })).join(' ')).toContain('LINEAR MODEL')
})

it('a place is not the start while pages before it are still unknown', () => {
  const text = (pending: boolean) => textOf([{ ...empty(), pending }, { ...empty(1), items: [item('Second page.', 500)] }], { skipHeaders: true })
  expect(isStart(text(true), { s: 0, w: -1 })).toBe(false)
  expect(isStart(text(false), { s: 0, w: -1 })).toBe(true)
})

describe('order of recognised pages', () => {
  const run = (missing: number[], entries: number[], done: number[]) => {
    const passed: number[] = []
    const order = new PageOrder(missing, (p) => passed.push(p.index))
    entries.forEach((i) => order.enter(i))
    return done.map((i) => (order.add(empty(i)), passed.splice(0)))
  }
  it('holds a page back until those before it are there', () => {
    expect(run([0, 1, 2, 3], [], [2, 1, 0, 3])).toEqual([[], [], [0, 1, 2], [3]])
  })
  it('passes on the page in view, and those after it', () => {
    expect(run([0, 1, 5, 6, 7], [6], [7, 6, 5, 1, 0])).toEqual([[], [6, 7], [5], [], [0, 1]])
  })
})
