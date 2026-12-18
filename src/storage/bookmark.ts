import type { WordRef } from '../text/types'
import { clearResume, loadResume, saveResume } from './settings'

/** The remembered place in one open document. Its key takes a moment to work out, so reading may start before it is known. */
export class Bookmark {
  /** Where reading stopped on an earlier visit. Null if there is nothing, or if reading has already started again. */
  readonly found: Promise<WordRef | null>
  #key: string | null = null
  #unsaved: (() => void) | null = null

  constructor(key: Promise<string>) {
    this.found = key.then(
      (key) => {
        this.#key = key
        if (!this.#unsaved) return loadResume(key)
        this.#unsaved()
        return null
      },
      () => null,
    )
  }

  /** Null forgets the place. */
  save(ref: WordRef | null) {
    const write = () => (ref ? saveResume(this.#key!, ref) : clearResume(this.#key!))
    if (this.#key === null) this.#unsaved = write
    else write()
  }
}
