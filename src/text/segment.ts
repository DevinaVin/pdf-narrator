import { isBulletGlyph, paragraphBreaks } from './paragraphs'
import type { DocText, Line, Position, Ref, Sentence, Word } from './types'

interface Token {
  text: string
  refs: Ref[]
  firstInLine: boolean
  lastInLine: boolean
  breakBefore: boolean
  bullet: boolean
}

function tokenize(lines: Line[]): Token[] {
  const tokens: Token[] = []
  const lineStarts: number[] = []
  lines.forEach((line) => {
    const start = tokens.length
    lineStarts.push(start)
    let partTokens: Token[] = [] // tokens of the previous part, for fake-bold repeats
    for (const part of line.parts) {
      const mine: Token[] = []
      let k = 0
      for (const m of part.text.matchAll(/\S+/gu)) {
        const ref: Ref = {
          page: line.page,
          item: part.item,
          start: part.start + m.index,
          end: part.start + m.index + m[0].length,
        }
        const last = tokens[tokens.length - 1]
        let tok: Token
        if (part.repeat) {
          tok = partTokens[k++]
          tok?.refs.push(ref)
        } else if (m.index === 0 && part.joinsPrev && tokens.length > start) {
          tok = last
          tok.text += m[0]
          tok.bullet = isBulletGlyph(tok.text)
          tok.refs.push(ref)
        } else {
          tok = { text: m[0], refs: [ref], firstInLine: tokens.length === start, lastInLine: false, breakBefore: false, bullet: isBulletGlyph(m[0]) }
          tokens.push(tok)
        }
        mine.push(tok)
      }
      if (!part.repeat) partTokens = mine
    }
    if (tokens.length > start) tokens[tokens.length - 1].lastInLine = true
  })
  const texts = (offset: number) => lineStarts.map((i) => (tokens[i + offset] && (offset === 0 || !tokens[i + offset].firstInLine) ? tokens[i + offset].text : ''))
  const { breaks, bullets } = paragraphBreaks(lines, texts(0), texts(1))
  lineStarts.forEach((i, li) => {
    if (!tokens[i]?.firstInLine) return
    tokens[i].breakBefore = breaks[li]
    tokens[i].bullet = bullets[li]
  })
  return tokens
}

const spokenOf = (text: string) => text.replace(/\u00AD/g, '').normalize('NFKC')
const HYPHEN_END = /\p{L}[-\u2010\u00AD]$/u

interface Built { word: Word; breakBefore: boolean }

function buildWords(tokens: Token[]): Built[] {
  const out: Built[] = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    let text = t.text
    let refs = t.refs
    let last = t.lastInLine
    for (let next = tokens[i + 1]; last && next && next.firstInLine && !next.breakBefore && HYPHEN_END.test(text) && /^\p{Ll}/u.test(next.text); next = tokens[i + 1]) {
      text = text.slice(0, -1) + next.text
      refs = refs.concat(next.refs)
      last = next.lastInLine
      i++
    }
    out.push({ word: { spoken: t.bullet ? '' : spokenOf(text), refs }, breakBefore: t.breakBefore })
  }
  return out
}

let segmenter: Intl.Segmenter | undefined

function sentencesOf(words: Word[]): Sentence[] {
  let text = ''
  const offsets: number[] = []
  for (const w of words) {
    if (w.spoken !== '' && text !== '') text += ' '
    offsets.push(text.length)
    text += w.spoken
  }
  if (text === '') return [] // bullet marks only; the caller attaches them to a neighbour
  segmenter ??= new Intl.Segmenter('en', { granularity: 'sentence' })
  const segs = [...segmenter.segment(text)]
  const sentences: Sentence[] = segs.map(() => ({ words: [], paragraphEnd: false }))
  let si = 0
  words.forEach((w, wi) => {
    while (si < segs.length - 1 && offsets[wi] >= segs[si].index + segs[si].segment.length) si++
    sentences[si].words.push(w)
  })
  sentences[sentences.length - 1].paragraphEnd = true
  return sentences.filter((s) => s.words.length > 0)
}

export function buildDocText(lines: Line[], pageCount: number, skippedLines: number): DocText {
  const built = buildWords(tokenize(lines))
  const sentences: Sentence[] = []
  let para: Word[] = []
  let orphans: Word[] = [] // bullet-only paragraphs, kept so their refs are not lost
  const flush = () => {
    if (!para.length) return
    const found = sentencesOf(para)
    if (!found.length) orphans.push(...para)
    else {
      found[0].words.unshift(...orphans)
      orphans = []
      sentences.push(...found)
    }
    para = []
  }
  for (const b of built) {
    if (b.breakBefore) flush()
    para.push(b.word)
  }
  flush()
  if (orphans.length && sentences.length) sentences[sentences.length - 1].words.push(...orphans)
  return { sentences, pageCount, skippedLines }
}

interface Entry { start: number; end: number; pos: Position }
const indexes = new WeakMap<DocText, Map<string, Entry[]>>()

function indexOf(doc: DocText): Map<string, Entry[]> {
  let idx = indexes.get(doc)
  if (!idx) {
    idx = new Map()
    doc.sentences.forEach((s, si) =>
      s.words.forEach((w, wi) => {
        for (const r of w.refs) {
          const k = `${r.page}:${r.item}`
          const list = idx!.get(k)
          const e = { start: r.start, end: r.end, pos: { s: si, w: wi } }
          if (list) list.push(e)
          else idx!.set(k, [e])
        }
      }),
    )
    indexes.set(doc, idx)
  }
  return idx
}

/** The word at a character offset of a text item; on whitespace or punctuation, the nearest word of the same item. */
export function wordAt(doc: DocText, ref: { page: number; item: number; offset: number }): Position | null {
  const list = indexOf(doc).get(`${ref.page}:${ref.item}`)
  if (!list) return null
  let best = list[0]
  let bestDist = Infinity
  for (const e of list) {
    const d = ref.offset < e.start ? e.start - ref.offset : ref.offset >= e.end ? ref.offset - e.end + 1 : 0
    if (d < bestDist) {
      best = e
      bestDist = d
    }
  }
  return best.pos
}
