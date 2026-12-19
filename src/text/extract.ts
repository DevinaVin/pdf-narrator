import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api'
import { assetUrls, pdfjs } from './pdfjs'
import type { RawItem, RawPage } from './types'

export type PdfErrorCode = 'password' | 'corrupt' | 'failed'

export class PdfError extends Error {
  constructor(public code: PdfErrorCode, cause?: unknown) {
    super(code === 'password' ? 'PDF is password-protected' : code === 'corrupt' ? 'Could not open PDF' : 'Could not read PDF', { cause })
    this.name = 'PdfError'
  }
}

/** pdf.js exports few of its exception classes, so match on the name. */
export function classifyError(e: unknown): PdfErrorCode {
  const name = (e as { name?: string } | null | undefined)?.name
  if (name === 'PasswordException') return 'password'
  if (name === 'InvalidPDFException' || name === 'FormatError' || name === 'MissingPDFException') return 'corrupt'
  return 'failed'
}

/** Maps a point of the unrotated page (relative to the view box) into the displayed orientation. */
function displayed(rotate: number, w: number, h: number) {
  switch (rotate) {
    case 90: return (u: number, v: number) => ({ x: v, y: w - u })
    case 180: return (u: number, v: number) => ({ x: w - u, y: h - v })
    case 270: return (u: number, v: number) => ({ x: h - v, y: u })
    default: return (u: number, v: number) => ({ x: u, y: v })
  }
}

/** Rejects with the signal's reason, and closes the document, once `signal` is aborted. */
export async function extractPages(
  data: ArrayBuffer,
  opts: { password?: string; signal?: AbortSignal } = {},
): Promise<{ doc: PDFDocumentProxy; pages: RawPage[] }> {
  opts.signal?.throwIfAborted()
  // pdf.js may detach the buffer it is given; callers still need their bytes.
  const task = pdfjs.getDocument({ ...assetUrls, data: new Uint8Array(data.slice(0)), password: opts.password, verbosity: 0,
    isEvalSupported: false, // no code is ever made from what is in a PDF
  })
  let doc: PDFDocumentProxy
  try {
    doc = await task.promise
  } catch (e) {
    void task.destroy().catch(() => {})
    throw new PdfError(classifyError(e), e)
  }
  try {
    const pages: RawPage[] = []
    for (let n = 1; n <= doc.numPages; n++) {
      opts.signal?.throwIfAborted()
      const page = await doc.getPage(n)
      const [x0, y0, x1, y1] = page.view
      const rotate = (((page.rotate ?? 0) % 360) + 360) % 360
      const toView = displayed(rotate, x1 - x0, y1 - y0)
      const sideways = rotate === 90 || rotate === 270
      // Not normalised: refs must index the original strings. NFKC is applied to `spoken` only.
      const textContent = await page.getTextContent({ disableNormalization: true })
      const items: RawItem[] = []
      for (const it of textContent.items) {
        if (!('str' in it)) continue // marked-content entries
        const [a, b, , , tx, ty] = it.transform
        const len = Math.hypot(a, b) || 1
        const start = toView(tx - x0, ty - y0)
        const end = toView(tx - x0 + (it.width * a) / len, ty - y0 + (it.width * b) / len)
        items.push({
          str: it.str,
          x: Math.min(start.x, end.x),
          y: start.y,
          h: it.height,
          w: Math.abs(end.x - start.x),
          hasEOL: it.hasEOL,
        })
      }
      pages.push({ index: n - 1, width: sideways ? y1 - y0 : x1 - x0, height: sideways ? x1 - x0 : y1 - y0, items, textContent })
    }
    return { doc, pages }
  } catch (e) {
    void doc.destroy().catch(() => {})
    opts.signal?.throwIfAborted()
    throw new PdfError(classifyError(e), e)
  }
}
