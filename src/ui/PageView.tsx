import { memo, useEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist/types/src/display/api'
import { pdfjs } from '../text/pdfjs'
import type { RawPage } from '../text'

/** Browsers refuse or run out of memory on very large canvases; past this the page is drawn softer instead. */
const MAX_CANVAS_PIXELS = 16_000_000
const MAX_CANVAS_SIDE = 8192
/** Wait for a window resize to settle before drawing again. The old drawing is stretched meanwhile. */
const REDRAW_DELAY = 150

interface Props {
  pdf: PDFDocumentProxy
  page: RawPage
  /** CSS pixels per PDF unit. */
  scale: number
  pixelRatio: number
  /** Called with one span per text item (same order as `page.items`) when the text is in place, and with null when it is gone. */
  onText: (page: number, spans: HTMLElement[] | null) => void
}

const isCancelled = (e: unknown) => ['RenderingCancelledException', 'AbortException'].includes((e as Error | null)?.name ?? '')

/** One page: a box of the right size from the start, drawn only while it is within one screen of the visible area. */
export const PageView = memo(function PageView({ pdf, page, scale, pixelRatio, onText }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const canvasHolder = useRef<HTMLDivElement>(null)
  const textHolder = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  const [failed, setFailed] = useState(false)
  // The text of a scanned page comes later, which is no reason to draw it again.
  const { index, width, height, textContent } = page

  useEffect(() => {
    const observer = new IntersectionObserver((entries) => setNear(entries[entries.length - 1].isIntersecting), { rootMargin: '100% 0px' })
    observer.observe(box.current!)
    return () => observer.disconnect()
  }, [])

  // Text. Its size follows the --total-scale-factor CSS variable, so a resize keeps the same spans.
  useEffect(() => {
    if (!near || !textContent) return
    const holder = textHolder.current!
    const container = document.createElement('div')
    container.className = 'textLayer'
    let layer: InstanceType<typeof pdfjs.TextLayer> | undefined
    let stopped = false
    const run = async () => {
      const proxy = await pdf.getPage(index + 1)
      if (stopped) return
      holder.replaceChildren(container)
      layer = new pdfjs.TextLayer({ textContentSource: textContent, container, viewport: proxy.getViewport({ scale: 1 }) })
      await layer.render()
      if (stopped) return
      const spans = layer.textDivs
      spans.forEach((span, item) => (span.dataset.item = String(item)))
      onText(index, spans)
    }
    run().catch((e) => {
      if (!stopped && !isCancelled(e)) console.error(e)
    })
    return () => {
      stopped = true
      layer?.cancel()
      container.remove()
      onText(index, null)
    }
  }, [near, pdf, index, textContent, onText])

  // Drawing. A new canvas replaces the old one only when it is finished.
  useEffect(() => {
    if (!near) return
    const holder = canvasHolder.current!
    let task: RenderTask | undefined
    let stopped = false
    const canvas = document.createElement('canvas')
    const draw = async () => {
      const proxy = await pdf.getPage(index + 1)
      if (stopped) return
      const [w, h] = [width! * scale, height * scale]
      const ratio = Math.min(pixelRatio, Math.sqrt(MAX_CANVAS_PIXELS / (w * h)), MAX_CANVAS_SIDE / Math.max(w, h))
      // A page can declare its own unit size; the layout works in plain units, so take it back out.
      const viewport = proxy.getViewport({ scale: (scale * ratio) / proxy.userUnit })
      canvas.width = Math.max(1, Math.round(w * ratio))
      canvas.height = Math.max(1, Math.round(h * ratio))
      task = proxy.render({ canvas, viewport })
      await task.promise
      if (stopped) return
      empty(holder)
      holder.append(canvas)
      setFailed(false)
    }
    const timer = setTimeout(() => {
      draw().catch((e) => {
        if (stopped || isCancelled(e)) return
        console.error(e)
        setFailed(true)
      })
    }, holder.childElementCount ? REDRAW_DELAY : 0)
    return () => {
      stopped = true
      clearTimeout(timer)
      task?.cancel()
      if (!canvas.isConnected) canvas.width = canvas.height = 0
    }
  }, [near, pdf, index, width, height, scale, pixelRatio])

  // Free the drawing, and what pdf.js kept to make it, once the page is far away or gone.
  useEffect(() => {
    if (!near) return
    const holder = canvasHolder.current!
    return () => {
      empty(holder)
      pdf.getPage(index + 1).then((proxy) => proxy.cleanup(), () => {}) // fails only when the document is already closed
    }
  }, [near, pdf, index])

  return (
    <div
      ref={box}
      className="page"
      data-testid={`page-${page.index}`}
      data-page={page.index}
      style={{ width: page.width! * scale, height: page.height * scale, '--total-scale-factor': scale } as React.CSSProperties}
    >
      <div ref={canvasHolder} className="page-drawing" aria-hidden="true" />
      <div ref={textHolder} className="page-text" />
      {failed && <p className="page-failed">This page couldn't be shown.</p>}
    </div>
  )
})

/** Removes the canvases and gives their memory back right away; some browsers hold on to it otherwise. */
function empty(holder: HTMLElement) {
  for (const canvas of holder.querySelectorAll('canvas')) canvas.width = canvas.height = 0
  holder.replaceChildren()
}
