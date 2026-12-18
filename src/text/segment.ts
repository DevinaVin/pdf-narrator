import { lineText } from './cleanup'
import type { DocText, Line, Position, Ref, Sentence, Word } from './types'

const PARAGRAPH_GAP = 1.5
const BULLETS = /^[•·▪‣◦]+$/u
const SENTENCE_END = /[.!?:]["'\u201D\u2019)\]\u00BB]*$/u
const SENTENCE_START = /^["'\u201C\u2018(\[\u00AB]*\p{Lu}/u

interface Token {
  text: string
  refs: Ref[]
  firstInLine: boolean
  lastInLine: boolean
  breakBefore: boolean
}

function tokenize(lines: Line[]): Token[] {
  const tokens: Token[] = []
  lines.forEach((line, li) => {
    const start = tokens.length
    for (const part of line.parts) {
      for (const m of part.text.matchAll(/\S+/gu)) {
        const ref: Ref = {
          page: line.page,
          item: part.item,
          start: part.start + m.index,
          end: part.start + m.index + m[0].length,
        }
        const last = tokens[tokens.length - 1]
        if (m.index === 0 && part.joinsPrev && tokens.length > start) {
          last.text += m[0]
          last.refs.push(ref)
        } else {
          tokens.push({ text: m[0], refs: [ref], firstInLine: tokens.length === start, lastInLine: false, breakBefore: false })
        }
      }
    }
    if (tokens.length === start) return
    tokens[tokens.length - 1].lastInLine = true
    const first = tokens[start]
    const isBullet = BULLETS.test(first.text) || first.text === '-'
    if (li === 0 || start === 0) return
    const prev = lines[li - 1]
    if (isBullet) first.breakBefore = true
    else if (prev.page !== line.page) {
      first.breakBefore = SENTENCE_END.test(lineText(prev.parts)) && SENTENCE_START.test(first.text)
    } else first.breakBefore = prev.gapAfter > PARAGRAPH_GAP
  })
  return tokens
}

const spokenOf = (text: string) => text.replace(/\u00AD/g, '').normalize('NFKC')

interface Built { word: Word; breakBefore: boolean }

function buildWords(tokens: Token[]): Built[] {
  const out: Built[] = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    const bullet = BULLETS.test(t.text) || (t.firstInLine && t.text === '-')
    let text = t.text
    let refs = t.refs
    const next = tokens[i + 1]
    if (
      t.lastInLine && next && next.firstInLine && !next.breakBefore &&
      /\p{L}[-\u00AD]$/u.test(text) && /^\p{Ll}/u.test(next.text)
    ) {
      text = text.slice(0, -1) + next.text
      refs = refs.concat(next.refs)
      i++
    }
    out.push({ word: { spoken: bullet ? '' : spokenOf(text), refs }, breakBefore: t.breakBefore })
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
  if (text === '') return [] // bullet marks only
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
  const flush = () => {
    if (para.length) sentences.push(...sentencesOf(para))
    para = []
  }
  for (const b of built) {
    if (b.breakBefore) flush()
    para.push(b.word)
  }
  flush()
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
