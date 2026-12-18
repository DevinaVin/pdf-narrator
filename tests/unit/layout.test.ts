import { describe, expect, it } from 'vitest'
import { cleanupPages, lineText } from '../../src/text/cleanup'
import { wordAt } from '../../src/text/segment'
import { build, page, sentenceTexts } from './helpers'

const at = (str: string, y: number, x = 72, extra: { h?: number; hasEOL?: boolean } = {}) => ({ str, y, x, ...extra })
const proseLines = (prefix: string, n: number, pitch: number, y0 = 700) =>
  Array.from({ length: n }, (_, i) => at(`${prefix}${i}${i === n - 1 ? '.' : ''}`, y0 - i * pitch))

describe('bullets at breaks and gaps', () => {
  it('1. a page break followed by an uppercase line ends a bullet item', () => {
    const d = build([page(0, ['\u2022 Ribosomes build proteins']), page(1, ['Summary: cells.'])])
    expect(sentenceTexts(d)).toEqual(['Ribosomes build proteins', 'Summary: cells.'])
  })
  it('1. a lowercase line after the page break continues the item', () => {
    const d = build([page(0, ['\u2022 Ribosomes build']), page(1, ['proteins.'])])
    expect(sentenceTexts(d)).toEqual(['Ribosomes build proteins.'])
  })
  it('5. the same holds across a column jump', () => {
    const p = page(0, [at('\u2022 Item one', 300, 72), at('Summary starts', 700, 320)])
    expect(sentenceTexts(build([p]))).toEqual(['Item one', 'Summary starts'])
  })
  it('6. a gap that ends the item clears the bullet state', () => {
    const p = page(0, [at('\u2022 Item one', 700, 72), at('Cells are the smallest', 700 - 18 - 30, 90), at('unit of life on earth.', 700 - 36 - 30, 72)])
    expect(sentenceTexts(build([p]))).toEqual(['Item one', 'Cells are the smallest unit of life on earth.'])
  })
  it('7. common bullet glyphs and dashes are not spoken', () => {
    const glyphs = ['\u25CF', '\u25CB', '\u25A0', '\u25A1', '\u25C6', '\u27A2', '\u27A4', '\uF0B7', '\uF0A7', '\uF0D8', '\u2013', '-']
    for (const g of glyphs) {
      const d = build([page(0, [`${g} First item`, `${g} Second item`])])
      expect(sentenceTexts(d), g).toEqual(['First item', 'Second item'])
      expect(d.sentences[0].words[0].spoken).toBe('')
    }
  })
  it('7. a dash glued to a word is not a bullet', () => {
    expect(sentenceTexts(build([page(0, ['-5 degrees', '\u2013ish is fine.'])]))).toEqual(['-5 degrees \u2013ish is fine.'])
  })
  it('keeps the refs of a bullet-only paragraph by attaching it to the next sentence', () => {
    const d = build([page(0, ['Intro text.', '\u2022', 'Next text.'])])
    expect(sentenceTexts(d)).toEqual(['Intro text.', 'Next text.'])
    const items = new Set(d.sentences.flatMap((s) => s.words).flatMap((w) => w.refs.map((r) => r.item)))
    expect([...items].sort()).toEqual([0, 1, 2])
    expect(wordAt(d, { page: 0, item: 1, offset: 0 })).toEqual({ s: 1, w: 0 })
  })
})

describe('line spacing', () => {
  it('2a. a double-spaced page after single-spaced pages stays whole', () => {
    const d = build([page(0, proseLines('a', 30, 14)), page(1, proseLines('b', 30, 14)), page(2, proseLines('c', 8, 28))])
    const s = d.sentences.find((x) => x.words.some((w) => w.spoken === 'c0'))!
    expect(s.words.some((w) => w.spoken === 'c7.')).toBe(true)
  })
  it('2b. a one-page document of double-spaced prose is one sentence', () => {
    const lines = ['one two', 'three four', 'five six', 'seven eight.'].map((t, i) => at(t, 700 - 28 * i))
    expect(build([page(0, lines)]).sentences).toHaveLength(1)
  })
  it('2c. a page of one-line headings is still split', () => {
    const d = build([page(0, proseLines('line', 8, 18)), page(1, [0, 1, 2, 3, 4].map((i) => at(`Heading ${i}`, 700 - i * 43)))])
    expect(sentenceTexts(d).filter((t) => t.startsWith('Heading'))).toHaveLength(5)
  })
})

describe('words from items', () => {
  it('3. an item that jumps far left on the same baseline starts a new word', () => {
    const p = page(0, [at('Chapter 3', 700, 400, { hasEOL: false }), at('Biology', 700, 72)])
    expect(build([p]).sentences[0].words.map((w) => w.spoken)).toEqual(['Chapter', '3', 'Biology'])
  })
  it('3. a fake-bold repeat is spoken once and both items stay clickable', () => {
    const p = page(0, [at('Bold', 700, 72, { hasEOL: false }), at('Bold', 700.4, 72.8, { hasEOL: false }), at('words here.', 700, 110)])
    const d = build([p])
    expect(sentenceTexts(d)).toEqual(['Bold words here.'])
    expect(d.sentences[0].words[0].refs.map((r) => r.item)).toEqual([0, 1])
    expect(wordAt(d, { page: 0, item: 1, offset: 1 })).toEqual({ s: 0, w: 0 })
    const [line] = cleanupPages([p], { skipHeaders: false }).lines
    expect(lineText(line.parts)).toBe('Bold words here.')
  })
  it('a repeat at a different position is real text', () => {
    const p = page(0, [at('no no', 700, 72, { hasEOL: false }), at('no no', 700, 140)])
    expect(sentenceTexts(build([p]))).toEqual(['no no no no'])
  })
})

describe('columns', () => {
  it('5. a hyphenated word joins across a column jump', () => {
    const p = page(0, [at('the informa-', 300, 72), at('tion age begins.', 700, 320)])
    const d = build([p])
    expect(sentenceTexts(d)).toEqual(['the information age begins.'])
    expect(d.sentences[0].words[1].refs).toHaveLength(2)
  })
  it('5. punctuation and capital rule applies at a column jump', () => {
    const p = page(0, [at('Column one ends.', 300, 72), at('Column two starts', 700, 320)])
    expect(sentenceTexts(build([p]))).toEqual(['Column one ends.', 'Column two starts'])
    const p2 = page(0, [at('Column one runs', 300, 72), at('on here.', 700, 320)])
    expect(sentenceTexts(build([p2]))).toEqual(['Column one runs on here.'])
  })
  it('5. a column jump is not a gap and stays out of the medians', () => {
    const p = page(0, [...proseLines('a', 5, 18, 400), ...proseLines('b', 5, 18, 700)])
    const { lines } = cleanupPages([p], { skipHeaders: false })
    expect(lines[4]).toMatchObject({ gapAfter: 0, jumpAfter: true })
    expect(lines[0].jumpAfter).toBe(false)
  })
})

describe('text height', () => {
  it('8. a heading ends the paragraph when the next line is smaller', () => {
    const p = page(0, [at('Introduction', 700, 72, { h: 24 }), at('Cells are small.', 668)])
    expect(sentenceTexts(build([p]))).toEqual(['Introduction', 'Cells are small.'])
  })
  it('8. a superscript does not change the line height', () => {
    const p = page(0, [
      at('The area grows as x', 700, 72, { hasEOL: false }),
      { str: '2', y: 704, x: 72 + 19 * 6, h: 7 },
      at('and then stops.', 682),
    ])
    expect(sentenceTexts(build([p]))).toEqual(['The area grows as x2 and then stops.'])
  })
  it('8. a drop cap does not change the line height', () => {
    const p = page(0, [at('T', 700, 72, { h: 30, hasEOL: false }), at('he cell divides', 700, 90), at('and grows.', 682)])
    expect(build([p]).sentences).toHaveLength(1)
  })
})

describe('hyphens', () => {
  it('chained line-end hyphens join into one word', () => {
    const d = build([page(0, ['inter-', 'nationaliza-', 'tion works.'])])
    expect(sentenceTexts(d)).toEqual(['internationalization works.'])
    expect(d.sentences[0].words[0].refs).toHaveLength(3)
  })
  it('U+2010 at a line end joins like a hyphen', () => {
    expect(sentenceTexts(build([page(0, ['informa\u2010', 'tion age.'])]))).toEqual(['information age.'])
  })
})


describe('round 2', () => {
  const stack = (rows: [string, number][], y0 = 700) => {
    let y = y0
    return rows.map(([str, gapBefore], i) => at(str, (y -= i ? gapBefore : 0)))
  }
  it('1a. note-style paragraphs with 30 pt gaps and 14 pt wrapped lines stay separate', () => {
    const p = page(0, stack([['Cell membranes', 0], ['Cells are the smallest', 30], ['unit of life on earth', 14], ['Ribosomes build proteins', 30]]))
    expect(sentenceTexts(build([p]))).toEqual(['Cell membranes', 'Cells are the smallest unit of life on earth', 'Ribosomes build proteins'])
  })
  const topics = () =>
    page(2, Array.from({ length: 5 }, (_, n) => [`Topic ${n}`, `Cells of kind ${n} are`, 'quite small']).flat().map((t, i) => at(t, 700 - (i % 3 === 0 ? 0 : 0) - i * 14 - Math.floor(i / 3) * 14)))
  it('1b. five topics after single-spaced prose pages are separate', () => {
    const d = build([page(0, proseLines('a', 30, 14)), page(1, proseLines('b', 30, 14)), topics()])
    const topicSentences = sentenceTexts(d).filter((t) => t.includes('Topic'))
    expect(topicSentences).toHaveLength(5)
    topicSentences.forEach((t) => expect(t.match(/Topic/g)).toHaveLength(1))
  })
  it('1c. the topics page alone is also separate', () => {
    expect(sentenceTexts(build([topics()]))).toHaveLength(5)
  })
  it('2. a drop cap on an offset baseline does not split the sentence', () => {
    const lower = page(0, [at('T', 672, 72, { h: 46 }), at('he cell divides fast and', 700, 110), at('keeps going on', 682, 110), at('until it stops.', 664, 110)])
    const higher = page(0, [at('T', 720, 72, { h: 46 }), at('he cell divides fast and', 700, 110), at('keeps going on', 682, 110), at('until it stops.', 664, 110)])
    for (const p of [lower, higher]) {
      const d = build([p])
      expect(d.sentences).toHaveLength(1)
      expect(d.sentences[0].words.slice(0, 2).map((w) => w.spoken)).toEqual(['T', 'he'])
    }
  })
  it('3. a word drawn as narrow one-letter items is not mistaken for fake bold', () => {
    const letters = [['h', 6], ['e', 6], ['l', 2.2], ['l', 2.2], ['o', 6]] as const
    let x = 72
    const items = letters.map(([str, w], i) => {
      const it = { str, x, y: 700, h: 12, w, hasEOL: i === letters.length - 1 }
      x += w
      return it
    })
    expect(sentenceTexts(build([{ index: 0, height: 792, items }]))).toEqual(['hello'])
  })
  it('4. a line-initial dash inside running prose is text, not a bullet', () => {
    const d = build([page(0, ['Cells are tiny units', '\u2013 the smallest unit \u2013 of all life.'])])
    expect(sentenceTexts(d)).toEqual(['Cells are tiny units \u2013 the smallest unit \u2013 of all life.'])
  })
  it('4. lowercase dash items after an unpunctuated lead-in are a list', () => {
    const d = build([page(0, ['Ingredients', '- flour', '- sugar'])])
    expect(sentenceTexts(d)).toEqual(['Ingredients', 'flour', 'sugar'])
    expect(d.sentences[1].words[0].spoken).toBe('')
  })
  it('4. a prose dash stays text when another dash line on the page is elsewhere', () => {
    const d = build([page(0, [at('Cells are tiny units', 700), at('\u2013 the smallest unit \u2013 of all life.', 682), at('- indented note', 640, 200)])])
    expect(sentenceTexts(d)[0]).toBe('Cells are tiny units \u2013 the smallest unit \u2013 of all life.')
  })
  it('1. single-page notes with 28 pt paragraph gaps split into ten sentences', () => {
    let y = 700
    const lines = Array.from({ length: 5 }, (_, n) => [`Topic ${n}`, `Cells of kind ${n} are`, 'quite small']).flat().map((t, i) => {
      if (i) y -= i % 3 === 2 ? 14 : 28
      return at(t, y)
    })
    expect(build([page(0, lines)]).sentences).toHaveLength(10)
  })
  it('2. an index heading letter is its own sentence, not a drop cap', () => {
    const p = page(0, [at('A', 700, 72, { h: 24 }), at('abdomen, 12', 676), at('acid, 14', 658)])
    expect(sentenceTexts(build([p]))).toEqual(['A', 'abdomen, 12 acid, 14'])
  })
})
