import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api'
import type { Worker } from 'tesseract.js'
import type { RawPage } from '../text/types'
import { PageOrder } from './order'
import { withScanText, type ScanBlock } from './scanText'

/** Width of the picture that is recognised. Larger is slower, and hardly better for printed text. */
const PICTURE_WIDTH = 1700
const MAX_SCALE = 5

interface Options {
  /** Page indexes to do first, asked again before each page. */
  first: () => number[]
  onPage: (page: RawPage) => void
  signal: AbortSignal
}

/**
 * Recognises the text of the pages that are marked `pending`, on this device. Each is reported once,
 * no longer pending, also when nothing was found on it. Rejects when the recognition cannot be started.
 */
export async function scanPages(pdf: PDFDocumentProxy, pages: RawPage[], { first, onPage, signal }: Options): Promise<void> {
  const left = new Set(pages.filter((p) => p.pending).map((p) => p.index))
  const order = new PageOrder(left, onPage)
  const take = () => {
    const wanted = first()
    for (const i of wanted) order.enter(i)
    for (const from of wanted) for (const i of [from, from + 1, from + 2]) if (left.delete(i)) return i
    const from = wanted[0] ?? 0
    const i = [...left].find((i) => i >= from) ?? [...left][0] // `left` is in page order
    if (i !== undefined) left.delete(i)
    return i
  }
  const stop = new AbortController()
  const ended = AbortSignal.any ? AbortSignal.any([signal, stop.signal]) : signal

  const lane = async () => {
    let worker: Worker | undefined
    let starting: Promise<Worker> | undefined
    try {
      for (let i = take(); i !== undefined && !ended.aborted && !stop.signal.aborted; i = take()) {
        const page = pages[i]
        let done: RawPage = { ...page, pending: false }
        const picture = await draw(pdf, page).catch((e) => void console.error(e)) // one broken page doesn't stop the rest
        if (picture && !ended.aborted && !isBlank(picture.canvas)) {
          worker ??= await (starting ??= startWorker())
          if (ended.aborted) break
          const { data } = await worker.recognize(picture.canvas, {}, { text: false, blocks: true })
          done = withScanText(page, (data.blocks ?? []) as ScanBlock[], picture.scale, picture.rotate, picture.view) ?? done
        }
        if (picture) picture.canvas.width = picture.canvas.height = 0
        if (!ended.aborted) order.add(done)
      }
    } catch (e) {
      stop.abort()
      throw e
    } finally {
      void worker?.terminate()
    }
  }
  await Promise.all(Array.from({ length: Math.min(lanes(), left.size) }, lane))
}

/** Leaves room for the voice and the page itself. */
const lanes = () => Math.min(4, Math.max(1, Math.floor((navigator.hardwareConcurrency || 2) / 2)))

async function startWorker(): Promise<Worker> {
  const { createWorker } = await import('tesseract.js')
  const dir = new URL(`${import.meta.env.BASE_URL}scan`, location.href).href
  return createWorker('eng', 1, {
    workerPath: `${dir}/worker.min.js`, corePath: dir, langPath: dir,
    workerBlobURL: false, cacheMethod: 'none', // the browser keeps the files as it does the rest of the app
  })
}

async function draw(pdf: PDFDocumentProxy, page: RawPage) {
  const proxy = await pdf.getPage(page.index + 1)
  const scale = Math.min(MAX_SCALE, PICTURE_WIDTH / page.width!)
  const viewport = proxy.getViewport({ scale: scale / proxy.userUnit })
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(page.width! * scale)
  canvas.height = Math.round(page.height * scale)
  await proxy.render({ canvas, viewport }).promise
  return { canvas, scale, rotate: (((proxy.rotate ?? 0) % 360) + 360) % 360, view: proxy.view }
}

/** Empty pages are common in books, and need no recognition. */
function isBlank(canvas: HTMLCanvasElement): boolean {
  const small = document.createElement('canvas')
  small.width = small.height = 160
  const context = small.getContext('2d', { willReadFrequently: true })!
  // The edges are left out, like the page number there.
  context.drawImage(canvas, 0, canvas.height * 0.08, canvas.width, canvas.height * 0.84, 0, 0, 160, 160)
  const { data } = context.getImageData(0, 0, 160, 160)
  let [low, high] = [255, 0]
  for (let i = 0; i < data.length; i += 4) {
    const light = (data[i] + data[i + 1] + data[i + 2]) / 3
    low = Math.min(low, light)
    high = Math.max(high, light)
  }
  return high - low < 12
}
