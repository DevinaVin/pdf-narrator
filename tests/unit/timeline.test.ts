import { describe, expect, it } from 'vitest'
import { pauseAfter, SECS_PER_CHAR, seekBy, SENTENCE_PAUSE, PARAGRAPH_PAUSE, textFrom } from '../../src/player/timeline'
import { docOf } from './helpers'

const doc = docOf('The cell divides fast.', 'It grows.', 'It rests a while.')

describe('textFrom', () => {
  it('starts at the clicked word', () => {
    expect(textFrom(doc, { s: 0, w: 2 })).toBe('divides fast.')
    expect(textFrom(doc, { s: 0, w: 0 })).toBe('The cell divides fast.')
    expect(textFrom(doc, { s: 0, w: -1 })).toBe('The cell divides fast.') // a whole sentence, no word marked
  })

  it('leaves out words that are not spoken, such as bullets', () => {
    const bullets = docOf('• Cells divide.', '•')
    bullets.sentences[0].words[0].spoken = bullets.sentences[1].words[0].spoken = ''
    expect(textFrom(bullets, { s: 0, w: 0 })).toBe('Cells divide.')
    expect(textFrom(bullets, { s: 1, w: 0 })).toBe('')
  })
})

describe('seekBy', () => {
  const known = new Map([[0, 8], [1, 6], [2, 7]])
  const guess = (s: number) => textFrom(doc, { s, w: 0 }).length * SECS_PER_CHAR

  it('lands at the right offset among known sentences, both ways', () => {
    expect(seekBy(doc, known, { s: 0, offset: 5 }, 10)).toEqual({ s: 2, offset: 1 })
    expect(seekBy(doc, known, { s: 2, offset: 1 }, -10)).toEqual({ s: 0, offset: 5 })
    expect(seekBy(doc, known, { s: 0, offset: 1 }, 3)).toEqual({ s: 0, offset: 4 })
    expect(seekBy(doc, known, { s: 0, offset: 0 }, 8)).toEqual({ s: 1, offset: 0 })
  })

  it('lands at the start of a sentence of unknown length', () => {
    expect(seekBy(doc, new Map([[0, 8]]), { s: 0, offset: 7.8 }, 0.5)).toEqual({ s: 1, offset: 0 })
    expect(seekBy(doc, new Map([[2, 7]]), { s: 2, offset: 1 }, -1 - guess(1) - 0.1)).toEqual({ s: 0, offset: 0 })
  })

  it('crosses unknown sentences by their estimated length', () => {
    const some = new Map([[0, 8], [2, 7]])
    expect(seekBy(doc, some, { s: 0, offset: 7 }, 1 + guess(1) + 2)).toEqual({ s: 2, offset: expect.closeTo(2) })
  })

  it('stays inside the document', () => {
    expect(seekBy(doc, known, { s: 1, offset: 1 }, -30)).toEqual({ s: 0, offset: 0 })
    expect(seekBy(doc, known, { s: 1, offset: 1 }, 60)).toEqual({ s: 2, offset: 7 })
    expect(seekBy(doc, new Map(), { s: 1, offset: 0 }, 60)).toEqual({ s: 2, offset: 0 })
  })
})

it('pauses longer after a paragraph', () => {
  expect([SENTENCE_PAUSE, PARAGRAPH_PAUSE]).toEqual([0.25, 0.6])
  expect(pauseAfter({ words: [], paragraphEnd: false })).toBe(0.25)
  expect(pauseAfter({ words: [], paragraphEnd: true })).toBe(0.6)
})
