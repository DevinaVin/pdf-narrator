import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api'
import { pdfjs } from './pdfjs'
import type { RawItem, RawPage } from './types'

export class PdfError extends Error {
  constructor(public code: 'password' | 'corrupt', cause?: unknown) {
    super(code === 'password' ? 'PDF is password-protected' : 'Could not open PDF', { cause })
    this.name = 'PdfError'
  }
}

export async function extractPages(
  data: ArrayBuffer,
  opts: { password?: string } = {},
): Promise<{ doc: PDFDocumentProxy; pages: RawPage[] }> {
  let doc: PDFDocumentProxy
  try {
    // pdf.js may detach the buffer it is given; callers still need their bytes.
    const copy = new Uint8Array(data.slice(0))
    doc = await pdfjs.getDocument({ data: copy, password: opts.password, verbosity: 0 }).promise
  } catch (e) {
    // PasswordException is not exported, so match on the name.
    throw new PdfError((e as Error)?.name === 'PasswordException' ? 'password' : 'corrupt', e)
  }
  try {
    const pages: RawPage[] = []
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n)
      // Not normalised: refs must index the original strings. NFKC is applied to `spoken` only.
      const textContent = await page.getTextContent({ disableNormalization: true })
      const items: RawItem[] = []
      for (const it of textContent.items) {
        if (!('str' in it)) continue // marked-content entries
        items.push({
          str: it.str,
          x: it.transform[4],
          y: it.transform[5],
          h: it.height,
          w: it.width,
          hasEOL: it.hasEOL,
        })
      }
      pages.push({ index: n - 1, height: page.view[3] - page.view[1], bottom: page.view[1], items, textContent })
    }
    return { doc, pages }
  } catch (e) {
    void doc.destroy()
    throw new PdfError('corrupt', e)
  }
}
