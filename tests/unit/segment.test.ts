import { describe, expect, it } from 'vitest'
import { wordAt } from '../../src/text/segment'
import { build, item, page, sentenceTexts, spokenText } from './helpers'

const one = (...lines: string[]) => build([page(0, lines)])

describe('buildDocText', () => {
  it('merges hyphenated word across lines', () => {
    const d = one('the informa-', 'tion age.')
    const word = d.sentences[0].words.find((w) => w.spoken === 'information')!
    expect(word.refs).toHaveLength(2)
    expect(word.refs[0]).toMatchObject({ item: 0, start: 4, end: 12 })
    expect(word.refs[1]).toMatchObject({ item: 1, start: 0, end: 4 })
    expect(sentenceTexts(d)).toEqual(['the information age.'])
  })

  it('does not merge when the next word is capitalised or the hyphen is not at line end', () => {
    expect(sentenceTexts(one('see Smith-', 'Jones now.'))).toEqual(['see Smith- Jones now.'])
    expect(sentenceTexts(one('well-known', 'facts.'))).toEqual(['well-known facts.'])
  })

  it('removes soft hyphens from spoken text and merges across a soft hyphen at line end', () => {
    expect(sentenceTexts(one('co\u00ADoperate now.'))).toEqual(['cooperate now.'])
    const d = one('informa\u00AD', 'tion.')
    expect(d.sentences[0].words).toHaveLength(1)
    expect(d.sentences[0].words[0]).toMatchObject({ spoken: 'information.' })
  })

  it('normalizes ligature', () => {
    const d = one('\uFB01sh swim.')
    expect(d.sentences[0].words[0].spoken).toBe('fish')
    expect(d.sentences[0].words[0].refs[0]).toMatchObject({ start: 0, end: 3 })
  })

  it('bullet not spoken', () => {
    const d = one('\u2022 Cells divide.')
    expect(spokenText(d.sentences[0])).toBe('Cells divide.')
    expect(d.sentences[0].words[0]).toMatchObject({ spoken: '' })
    expect(d.sentences[0].words[0].refs).toHaveLength(1)
  })

  it('a bullet starts a new paragraph so items do not merge', () => {
    const d = one('Intro line', '\u2022 First item', '\u2022 Second item', '- Third item')
    expect(sentenceTexts(d)).toEqual(['Intro line', 'First item', 'Second item', 'Third item'])
    expect(d.sentences.map((s) => s.paragraphEnd)).toEqual([true, true, true, true])
  })

  it('a dash is a bullet only as the first token of a line', () => {
    expect(sentenceTexts(one('Wait - what? Yes -', 'no.'))).toEqual(['Wait - what?', 'Yes - no.'])
  })

  it('sentence spanning pages', () => {
    const d = build([page(0, ['The cell']), page(1, ['divides fast.'])])
    expect(d.sentences).toHaveLength(1)
    expect(d.sentences[0].words.map((w) => w.refs[0].page)).toEqual([0, 0, 1, 1])
    expect(sentenceTexts(d)).toEqual(['The cell divides fast.'])
  })

  it('ends a paragraph at a page break only after terminal punctuation and before a capital', () => {
    const cases: [string, string, number][] = [
      ['Done here.', 'Next starts', 2],
      ['Done here.', 'next starts', 1],
      ['Done here', 'Next starts', 1],
      ['Is it done?', 'Next starts', 2],
      ['He said \u201Cdone.\u201D', 'Next starts', 2],
      ['Items follow:', 'Next starts', 2],
    ]
    for (const [a, b, count] of cases) {
      const d = build([page(0, [a]), page(1, [b])])
      expect(d.sentences.length, `${a} | ${b}`).toBe(count)
      if (count === 2) expect(d.sentences[0].paragraphEnd).toBe(true)
    }
  })

  it('a paragraph end forces a sentence boundary even without punctuation', () => {
    const d = build([page(0, ['Title words', { str: 'Body starts here.', y: 700 - 18 - 30 }])])
    expect(sentenceTexts(d)).toEqual(['Title words', 'Body starts here.'])
    expect(d.sentences[0].paragraphEnd).toBe(true)
  })

  it('skipped headers and footers do not affect detection across a page break', () => {
    const furniture = (i: number) => [{ str: 'Biology Notes', y: 756 }, { str: String(i + 1), y: 30 }]
    const pages = [0, 1, 2].map((i) => page(i, [...furniture(i), i === 0 ? 'The cell' : i === 1 ? 'divides fast. Then' : 'stops.']))
    const d = build(pages)
    expect(sentenceTexts(d)).toEqual(['The cell divides fast.', 'Then stops.'])
    expect(d.skippedLines).toBe(6)
  })

  it('makes one word with several refs from items that touch', () => {
    const p = page(0, [
      { str: 'inform', y: 700, x: 72, hasEOL: false },
      { str: 'ation', y: 700, x: 108, hasEOL: false },
      { str: 'rocks.', y: 700, x: 150, hasEOL: true },
    ])
    const d = build([p])
    expect(d.sentences[0].words.map((w) => [w.spoken, w.refs.length])).toEqual([['information', 2], ['rocks.', 1]])
  })

  it('splits words at a visible gap even without a space character', () => {
    const p = page(0, [
      { str: 'left', y: 700, x: 72, hasEOL: false },
      { str: 'right.', y: 700, x: 200, hasEOL: true },
    ])
    expect(sentenceTexts(build([p]))).toEqual(['left right.'])
    expect(build([p]).sentences[0].words).toHaveLength(2)
  })

  it('splits sentences with Intl.Segmenter and marks only the last as paragraph end', () => {
    const d = one('One is here. Two is here! Three?')
    expect(sentenceTexts(d)).toEqual(['One is here.', 'Two is here!', 'Three?'])
    expect(d.sentences.map((s) => s.paragraphEnd)).toEqual([false, false, true])
  })

  it('keeps every non-skipped, non-bullet token in order, changing only NFKC and soft hyphens', () => {
    const lines = [
      'Cells (\u201Csmall\u201D) are \uFB01rst seen in 1665; informa-',
      'tion spread. \u2022 Mito-chondria, e.g. $5.50 -- ok?',
      '\u2022 Item co\u00ADop one\u2014two',
      '- Dash item',
      'End.',
    ]
    const d = build([page(0, lines)])
    const got = d.sentences.flatMap((s) => s.words).map((w) => w.spoken).filter(Boolean)
    const expected = lines
      .join(' ')
      .split(/\s+/)
      .filter((t) => !/^[\u2022-]$/.test(t))
      .join(' ')
      .replace('informa- tion', 'information')
      .replace(/\u00AD/g, '')
      .normalize('NFKC')
      .split(' ')
    expect(got).toEqual(expected)
  })
})

describe('bullet items', () => {
  const at = (str: string, y: number, x: number) => ({ str, y, x })
  it('a wrapped, indented bullet stays whole and the next flush-left line starts a paragraph', () => {
    const d = build([page(0, [
      at('\u2022 First item that wraps', 700, 72), at('onto an indented line', 682, 90), at('and again here.', 664, 90),
      at('Plain text follows', 646, 72),
    ])])
    expect(sentenceTexts(d)).toEqual(['First item that wraps onto an indented line and again here.', 'Plain text follows'])
  })
  it('a flush-left line ends a bullet item even without punctuation', () => {
    const d = build([page(0, [at('\u2022 Item one', 700, 72), at('Not part of it', 682, 72)])])
    expect(sentenceTexts(d)).toEqual(['Item one', 'Not part of it'])
  })
  it('ordinary text with an equal indent is unaffected when no bullet came first', () => {
    expect(sentenceTexts(build([page(0, [at('keeps going', 700, 72), at('on this line.', 682, 72)])]))).toEqual(['keeps going on this line.'])
  })
})

describe('paragraph gaps', () => {
  const lines = (n: number, pitch: number, extra: Record<number, number> = {}) => {
    let y = 700
    return Array.from({ length: n }, (_, i) => {
      y -= (i ? pitch : 0) + (extra[i] ?? 0)
      return { str: `line${i}${i === n - 1 ? '.' : ''}`, y }
    })
  }
  it('single spacing is unchanged: pitch 1.5 stays together, a blank line splits', () => {
    expect(build([page(0, lines(6, 18))]).sentences).toHaveLength(1)
    expect(build([page(0, lines(6, 18, { 3: 18 }))]).sentences).toHaveLength(2)
  })
  it('double-spaced lines of one sentence stay one sentence', () => {
    expect(build([page(0, lines(8, 29))]).sentences).toHaveLength(1)
  })
  it('a larger gap on a double-spaced page still splits', () => {
    expect(build([page(0, lines(8, 29, { 4: 29 }))]).sentences).toHaveLength(2)
  })
  it('a short page borrows the document-wide typical gap', () => {
    // page 1 has 2 gaps only; a lowercase start also means no page-break paragraph
    const d = build([page(0, lines(8, 29)), page(1, lines(3, 29))])
    expect(d.sentences.every((x) => !x.paragraphEnd || x === d.sentences.at(-1))).toBe(true)
  })
  it('a page of one-line paragraphs is not mistaken for spacing', () => {
    const single = page(0, lines(8, 18))
    const sparse = page(1, [0, 1, 2, 3, 4].map((i) => ({ str: `Heading ${i}`, y: 700 - i * 43 })))
    const d = build([single, sparse])
    expect(sentenceTexts(d).filter((t) => t.startsWith('Heading'))).toHaveLength(5)
  })
})

describe('wordAt', () => {
  const d = one('alpha beta gamma delta.')
  it('maps offset to position', () => {
    expect(wordAt(d, { page: 0, item: 0, offset: 13 })).toEqual({ s: 0, w: 2 })
    expect(wordAt(d, { page: 0, item: 0, offset: 0 })).toEqual({ s: 0, w: 0 })
    expect(wordAt(d, { page: 0, item: 0, offset: 22 })).toEqual({ s: 0, w: 3 })
  })
  it('returns the nearest word in the item for offsets on whitespace', () => {
    expect(wordAt(d, { page: 0, item: 0, offset: 5 })).toEqual({ s: 0, w: 0 }) // space after alpha, tie goes earlier
    expect(wordAt(d, { page: 0, item: 0, offset: 99 })).toEqual({ s: 0, w: 3 })
  })
  it('finds the word of either half of a dehyphenated word', () => {
    const h = one('the informa-', 'tion age.')
    expect(wordAt(h, { page: 0, item: 0, offset: 6 })).toEqual({ s: 0, w: 1 })
    expect(wordAt(h, { page: 0, item: 1, offset: 1 })).toEqual({ s: 0, w: 1 })
  })
  it('returns null for items without words', () => {
    const p = page(0, ['Body.'])
    p.items.push(item('', 650))
    const dd = build([p])
    expect(wordAt(dd, { page: 0, item: 1, offset: 0 })).toBeNull()
    expect(wordAt(dd, { page: 5, item: 0, offset: 0 })).toBeNull()
  })
})
