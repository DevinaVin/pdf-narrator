import { describe, expect, it } from 'vitest'
import { textOf } from '../../src/text'
import { isStart, movePlace, placeOf, refOf } from '../../src/text/place'
import { build, page, spokenText } from './helpers'

const header = { str: 'Biology Notes', y: 780 }
const footer = (n: number) => ({ str: `Page ${n}`, y: 20 })
const pages = [
  page(0, [header, 'Alpha beta gamma. Delta epsilon.', footer(1)]),
  page(1, [header, 'Zeta eta theta. Iota kappa.', footer(2)]),
  page(2, [header, 'Lambda mu nu.', footer(3)]),
]
const without = build(pages)
const withAll = build(pages, false)
const wordsFrom = (doc: typeof without, p: { s: number; w: number } | null) => p && spokenText({ words: doc.sentences[p.s].words.slice(Math.max(0, p.w)) })
const find = (doc: typeof without, word: string) => {
  const s = doc.sentences.findIndex((x) => x.words.some((w) => w.spoken === word))
  return { s, w: doc.sentences[s].words.findIndex((w) => w.spoken === word) }
}

describe('placeOf', () => {
  it('finds the same word again, also in a text that was cut differently', () => {
    const ref = refOf(without, find(without, 'eta'))
    expect(ref).toEqual({ page: 1, item: 1, offset: 5 })
    expect(placeOf(without, ref)).toEqual(find(without, 'eta'))
    expect(placeOf(withAll, ref)).toEqual(find(withAll, 'eta'))
  })

  it('stands for the whole sentence when the word is its first', () => {
    expect(placeOf(without, refOf(without, { s: 1, w: -1 }))).toEqual({ s: 1, w: -1 })
  })

  it('takes the next word on the page when that text is not read any more, or else nothing', () => {
    expect(wordsFrom(without, placeOf(without, { page: 1, item: 0, offset: 3 }))).toBe('Zeta eta theta.')
    expect(placeOf(without, { page: 1, item: 2, offset: 0 })).toBeNull()
    expect(placeOf(without, { page: 9, item: 0, offset: 0 })).toBeNull()
  })
})

describe('movePlace', () => {
  it('keeps the word in both directions', () => {
    const there = movePlace(without, find(without, 'kappa.'), withAll)
    expect(there).toEqual(find(withAll, 'kappa.'))
    expect(movePlace(withAll, there!, without)).toEqual(find(without, 'kappa.'))
  })

  it('goes on to the next page from a footer that is now skipped, and nowhere from the last', () => {
    const footers = withAll.sentences.flatMap((x, s) => x.words.flatMap((w, i) => (w.spoken === 'Page' ? [{ s, w: i }] : [])))
    expect(wordsFrom(without, movePlace(withAll, footers[0], without))).toBe('Zeta eta theta.')
    expect(movePlace(withAll, footers[2], without)).toBeNull()
  })
})

it('leaves nothing to read when headers are skipped and there is nothing else', () => {
  const stamps = [0, 1, 2].map((i) => page(i, [{ str: 'Scanned by an app', y: 20 }, { str: String(i + 1), y: 780 }]))
  expect(textOf(stamps, { skipHeaders: true }).sentences).toEqual([])
  const all = textOf(stamps, { skipHeaders: false })
  expect(all.sentences).not.toEqual([])
  expect(movePlace(all, { s: 0, w: -1 }, textOf(stamps, { skipHeaders: true }))).toBeNull()
})

it('isStart knows the first word that is spoken, after a bullet too', () => {
  expect(isStart(without, { s: 0, w: -1 })).toBe(true)
  expect(isStart(without, { s: 0, w: 1 })).toBe(false)
  expect(isStart(without, { s: 1, w: -1 })).toBe(false)
  const list = build([page(0, ['\u2022 Ribosomes build proteins'])])
  expect(list.sentences[0].words[0].spoken).toBe('')
  expect(isStart(list, { s: 0, w: 1 })).toBe(true)
  expect(isStart(list, { s: 0, w: 2 })).toBe(false)
})
