import type { DocText, Position, RawPage, Ref } from '../text'

/** Text spans of the pages that are drawn right now, by page index. */
export type Layers = Map<number, HTMLElement[]>

const SENTENCE = 'reading'
const WORD = 'reading-word'
const hasHighlightApi = () => typeof CSS !== 'undefined' && 'highlights' in CSS

/** Marks the current sentence, and the current word within it, on whichever of its pages are drawn. */
export function paintHighlight(doc: DocText, pages: RawPage[], layers: Layers, current: Position | null) {
  clearHighlight()
  const sentence = current && doc.sentences[current.s]
  if (!sentence) return
  const marks = [
    [SENTENCE, joinRefs(sentence.words.flatMap((w) => w.refs), pages)],
    [WORD, sentence.words[current.w]?.refs ?? []],
  ] as const
  for (const [name, refs] of marks) {
    const drawn = refs.flatMap((ref) => {
      const span = layers.get(ref.page)?.[ref.item]
      return span?.firstChild ? [{ ref, span }] : []
    })
    if (!hasHighlightApi()) {
      for (const { span } of drawn) span.classList.add(name)
      continue
    }
    const highlight = new Highlight(...drawn.map(({ ref, span }) => {
      const range = document.createRange()
      range.setStart(span.firstChild!, ref.start)
      range.setEnd(span.firstChild!, ref.end)
      return range
    }))
    highlight.priority = name === WORD ? 1 : 0
    CSS.highlights.set(name, highlight)
  }
}

export function clearHighlight() {
  if (!hasHighlightApi()) {
    for (const name of [SENTENCE, WORD]) for (const el of document.querySelectorAll(`.${name}`)) el.classList.remove(name)
    return
  }
  CSS.highlights.delete(SENTENCE)
  CSS.highlights.delete(WORD)
}

/** Joins neighbouring words into one stretch, so the spaces between them are marked as well. */
function joinRefs(refs: Ref[], pages: RawPage[]): Ref[] {
  const out: Ref[] = []
  for (const ref of refs) {
    const last = out[out.length - 1]
    if (last && last.page === ref.page && last.item === ref.item && ref.start >= last.end) {
      last.end = ref.end
      continue
    }
    if (last && last.page === ref.page && ref.item > last.item + 1) {
      const between = pages[ref.page].items.slice(last.item + 1, ref.item)
      if (between.every((it) => !it.str.trim())) {
        between.forEach((it, i) => it.str && out.push({ page: ref.page, item: last.item + 1 + i, start: 0, end: it.str.length }))
      }
    }
    out.push({ ...ref })
  }
  return out
}
