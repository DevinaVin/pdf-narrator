import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type Ref } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api'
import type { DocText, Position, RawPage } from '../text'
import { Follower, scrollDelta, type Extent } from './follow'
import { clearHighlight, paintHighlight, type Layers } from './highlight'
import { wordFromPoint } from './locate'
import { PageView } from './PageView'

/** Pages fill the available width up to this, and are never enlarged more than this. */
const MAX_PAGE_WIDTH = 1000
const MAX_SCALE = 1.4
/** Moving further than this with the mouse button down selects text instead of clicking. */
const DRAG_PX = 4

export interface PdfViewHandle {
  /** Scrolls to what is being read, and keeps following it even if the reader has just scrolled away. */
  follow(): void
  /** Index of the page in the middle of the window. */
  pageInView(): number
}

interface Props {
  ref?: Ref<PdfViewHandle>
  doc: DocText
  pdf: PDFDocumentProxy
  /** The pages `doc` was made from, so that text offsets match. */
  pages: RawPage[]
  current: Position | null
  onWordClick: (p: Position) => void
}

/** A place in the document that stays meaningful when pages change size. */
interface Anchor { page: number; fraction: number; y: number }

export function PdfView({ ref, doc, pdf, pages, current, onWordClick }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const layers = useRef<Layers>(new Map())
  const follower = useRef<Follower | null>(null)
  const anchor = useRef<Anchor | null>(null)
  const pressed = useRef<{ x: number; y: number; mouse: boolean } | null>(null)
  const [layout, setLayout] = useState<{ width: number; pixelRatio: number } | null>(null)
  const scaleOf = (page: RawPage) => Math.min(Math.min(layout!.width, MAX_PAGE_WIDTH) / page.width!, MAX_SCALE)

  // The latest values, for listeners that outlive a render.
  const state = useRef({ doc, pages, current })
  useLayoutEffect(() => {
    state.current = { doc, pages, current }
  })

  useLayoutEffect(() => {
    const f = (follower.current = new Follower())
    f.scrollBy(-window.scrollY, false) // a new document starts at the top
    return () => f.destroy()
  }, [])

  useLayoutEffect(() => {
    let last = ''
    // Runs before the pages change size, while the old layout can still be measured.
    const measure = () => {
      const next = { width: root.current!.clientWidth, pixelRatio: window.devicePixelRatio || 1 }
      if (last === `${next.width} ${next.pixelRatio}`) return
      last = `${next.width} ${next.pixelRatio}`
      anchor.current ??= readAnchor(root.current!, state.current)
      setLayout(next)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(root.current!)
    window.addEventListener('resize', measure) // catches zooming, which can leave the width alone
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [])

  useLayoutEffect(() => {
    const a = anchor.current
    anchor.current = null
    if (!a) return
    const r = pageElement(root.current!, a.page)?.getBoundingClientRect()
    if (r) follower.current?.scrollBy(r.top + a.fraction * r.height - a.y, false)
  }, [layout])

  const paint = useCallback(() => {
    const { doc, pages, current } = state.current
    paintHighlight(doc, pages, layers.current, current)
  }, [])

  const onText = useCallback((page: number, spans: HTMLElement[] | null) => {
    if (spans) layers.current.set(page, spans)
    else layers.current.delete(page)
    const { doc, current } = state.current
    if (spans && current && doc.sentences[current.s]?.words.some((w) => w.refs.some((r) => r.page === page))) paint()
  }, [paint])

  useEffect(() => {
    paint()
    return clearHighlight
  }, [paint, doc, pages, current])

  const keepInView = useCallback(() => {
    if (follower.current!.paused) return
    const where = readingExtent(root.current!, state.current)
    if (where) follower.current!.scrollBy(scrollDelta(where.sentence, where.word, readableView()), true)
  }, [])
  const followed = useRef(doc)
  useEffect(() => {
    // Another text of the same pages moves nothing. If it is being read, a new position follows.
    if (followed.current === doc) keepInView()
    followed.current = doc
  }, [keepInView, doc, current])
  useImperativeHandle(ref, () => ({
    follow() {
      follower.current!.resume()
      keepInView()
    },
    pageInView() {
      const middle = window.innerHeight / 2
      const at = [...root.current!.children].findIndex((el) => el.getBoundingClientRect().bottom > middle)
      return Math.max(0, at)
    },
  }), [keepInView])

  const onPointerDown = (e: PointerEvent) => {
    pressed.current = { x: e.clientX, y: e.clientY, mouse: e.pointerType === 'mouse' }
  }

  const onClick = (e: MouseEvent) => {
    const from = pressed.current
    pressed.current = null
    if (from?.mouse && Math.hypot(e.clientX - from.x, e.clientY - from.y) > DRAG_PX) return
    // For a finger or pen the browser tells taps from scrolls itself; only a long press that selected text is left out.
    if (from && !from.mouse && !getSelection()?.isCollapsed) return
    if (e.detail > 1 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return // selecting a word, or extending a selection
    // A finger can slide onto the next line before it lifts; what counts is where it came down.
    const { x, y } = from && !from.mouse ? from : { x: e.clientX, y: e.clientY }
    const index = Number(document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-page]')?.dataset.page ?? NaN)
    const spans = layers.current.get(index)
    if (!spans) return
    const word = wordFromPoint(doc, pages[index], spans, scaleOf(pages[index]), x, y)
    if (!word) return
    follower.current!.resume()
    onWordClick(word)
  }

  return (
    <div ref={root} className="pages" onPointerDown={onPointerDown} onClick={onClick}>
      {layout && pages.map((page) => (
        <PageView key={page.index} pdf={pdf} page={page} scale={scaleOf(page)} pixelRatio={layout.pixelRatio} onText={onText} />
      ))}
    </div>
  )
}

interface Reading { doc: DocText; pages: RawPage[]; current: Position | null }

const pageElement = (root: HTMLElement, page: number) => root.children[page] as HTMLElement | undefined

/** The part of the window not covered by the header and the player bar, which both grow when they show a message. */
function readableView(): Extent {
  const bottomBar = parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom) || 0
  return { top: document.querySelector('header')?.getBoundingClientRect().bottom ?? 0, bottom: window.innerHeight - bottomBar }
}

/** Where the current sentence and word are, also when their page is not drawn. */
function readingExtent(root: HTMLElement, { doc, pages, current }: Reading): { sentence: Extent; word: Extent } | null {
  const words = current && doc.sentences[current.s]?.words
  const word = words?.[current!.w] ?? words?.[0]
  if (!words || !word) return null
  const extent = (refs: { page: number; item: number }[]): Extent => {
    const out = { top: Infinity, bottom: -Infinity }
    for (const { page, item } of refs) {
      const r = pageElement(root, page)!.getBoundingClientRect()
      const perUnit = r.height / pages[page].height
      const { y, h } = pages[page].items[item]
      const baseline = r.top + (pages[page].height - y) * perUnit
      out.top = Math.min(out.top, baseline - h * perUnit)
      out.bottom = Math.max(out.bottom, baseline + h * 0.25 * perUnit)
    }
    return out
  }
  return { sentence: extent(words.flatMap((w) => w.refs)), word: extent(word.refs) }
}

/** The word being read if it is on screen, otherwise whatever is in the upper part of the view. */
function readAnchor(root: HTMLElement, reading: Reading): Anchor | null {
  const view = readableView()
  const word = readingExtent(root, reading)?.word
  const y = word && word.top >= view.top && word.bottom <= view.bottom ? word.top : view.top + (view.bottom - view.top) * 0.3
  let anchor: Anchor | null = null
  for (const page of reading.pages) {
    const r = pageElement(root, page.index)?.getBoundingClientRect()
    if (!r) return null
    if (r.top > y) break
    anchor = { page: page.index, fraction: Math.min((y - r.top) / r.height, 1), y }
  }
  return anchor
}
