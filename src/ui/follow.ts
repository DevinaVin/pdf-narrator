/** Vertical extent in CSS pixels. */
export interface Extent { top: number; bottom: number }

/** How long auto-scroll stays out of the way after the reader scrolls. */
const PAUSE_MS = 5000
/** A smooth scroll that gets a new target can drift a little the old way first. */
const WRONG_WAY_PX = 50
const hasScrollEnd = typeof window !== 'undefined' && 'onscrollend' in window
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '])

/**
 * How far to scroll so that the sentence can be read comfortably, or 0 when it already can.
 * All extents are relative to the window. A sentence too tall for the view is followed by word.
 */
export function scrollDelta(sentence: Extent, word: Extent, view: Extent): number {
  const height = view.bottom - view.top
  const margin = height * 0.1
  const target = sentence.bottom - sentence.top > height - 2 * margin ? word : sentence
  if (target.top >= view.top + margin && target.bottom <= view.bottom - margin) return 0
  return target.top - (view.top + Math.min(height * 0.3, Math.max(margin, height - margin - (target.bottom - target.top))))
}

/** Scrolls the window for the app and tells its own scrolling apart from the reader's. */
export class Follower {
  #own = false
  #target = 0
  /** The closest the current scroll has come to its target. */
  #closest = 0
  #timer = 0
  #pausedUntil = 0
  #stop = new AbortController()

  constructor() {
    const on = (type: string, fn: (e: Event) => void) => window.addEventListener(type, fn, { passive: true, signal: this.#stop.signal })
    on('wheel', () => this.#userMoved())
    on('touchmove', () => this.#userMoved())
    on('keydown', (e) => {
      if (e.defaultPrevented) return // the player took it
      const onControl = (e.target as Element | null)?.closest?.('button, input, select, textarea')
      if (SCROLL_KEYS.has((e as KeyboardEvent).key) && !onControl) this.#userMoved()
    })
    on('pointerdown', (e) => {
      if ((e as PointerEvent).clientX >= document.documentElement.clientWidth) this.#userMoved() // on the scrollbar
    })
    // Not every browser reports presses on the scrollbar, so also notice a page that moves the wrong way.
    on('scroll', () => {
      const distance = Math.abs(window.scrollY - this.#target)
      if (!this.#own || distance > this.#closest + WRONG_WAY_PX) return this.#userMoved()
      this.#closest = Math.min(this.#closest, distance)
      this.#expectEnd(150)
    })
    on('scrollend', () => (this.#own = false))
  }

  get paused() {
    return performance.now() < this.#pausedUntil
  }

  resume() {
    this.#pausedUntil = 0
  }

  scrollBy(delta: number, smooth: boolean) {
    const limit = document.documentElement.scrollHeight - window.innerHeight
    const top = Math.max(0, Math.min(window.scrollY + delta, limit))
    if (Math.abs(top - window.scrollY) < 1) return
    this.#own = true
    this.#target = top
    this.#closest = Math.abs(top - window.scrollY)
    this.#expectEnd(1000)
    window.scrollTo({ top, behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant' })
  }

  destroy() {
    clearTimeout(this.#timer)
    this.#stop.abort()
  }

  #userMoved() {
    this.#own = false
    this.#pausedUntil = performance.now() + PAUSE_MS
  }

  /** For browsers without `scrollend`. */
  #expectEnd(ms: number) {
    clearTimeout(this.#timer)
    if (!hasScrollEnd) this.#timer = window.setTimeout(() => (this.#own = false), ms)
  }
}
