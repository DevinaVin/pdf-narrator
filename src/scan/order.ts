import type { RawPage } from '../text/types'

/**
 * Several pages are recognised at once, and a later one may be ready first. This holds it back until the
 * pages before it are there, so that reading never starts after a page that is still missing. Only the
 * pages marked with `enter`, where the reader is looking, are passed on without waiting.
 */
export class PageOrder {
  #missing: Set<number>
  #held = new Map<number, RawPage>()
  #entries = new Set<number>([0])
  #pass: (page: RawPage) => void

  constructor(missing: Iterable<number>, pass: (page: RawPage) => void) {
    this.#missing = new Set(missing)
    this.#pass = pass
  }

  enter(index: number) {
    this.#entries.add(index)
  }

  add(page: RawPage) {
    this.#held.set(page.index, page)
    for (let i = page.index; this.#held.has(i) && (this.#entries.has(i) || !this.#missing.has(i - 1)); i++) {
      this.#missing.delete(i)
      this.#pass(this.#held.get(i)!)
      this.#held.delete(i)
    }
  }
}
