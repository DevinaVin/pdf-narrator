import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Follower, scrollDelta } from '../../src/ui/follow'

const view = { top: 50, bottom: 1050 }

describe('scrollDelta', () => {
  it('stays put while the sentence is comfortably visible', () => {
    const s = { top: 200, bottom: 260 }
    expect(scrollDelta(s, s, view)).toBe(0)
  })

  it('moves a sentence below, above or at the edge of the view into its upper part', () => {
    for (const top of [2000, -900, 1000]) {
      const s = { top, bottom: top + 60 }
      expect(top - scrollDelta(s, s, view)).toBe(350)
    }
  })

  it('shows all of a tall sentence that still fits', () => {
    const s = { top: 900, bottom: 1650 }
    const delta = scrollDelta(s, s, view)
    expect(s.top - delta).toBeGreaterThanOrEqual(150)
    expect(s.bottom - delta).toBeLessThanOrEqual(950)
  })

  it('follows the word when the sentence is taller than the view', () => {
    const s = { top: -100, bottom: 1800 }
    expect(scrollDelta(s, { top: 400, bottom: 420 }, view)).toBe(0)
    expect(scrollDelta(s, { top: 1500, bottom: 1520 }, view)).toBe(1150)
  })
})

describe('Follower', () => {
  const fake = Object.assign(new EventTarget(), {
    scrollY: 0, innerHeight: 500, setTimeout,
    scrollTo({ top }: { top: number }) {
      fake.scrollY = top
      fake.dispatchEvent(new Event('scroll'))
    },
  })
  let follower: Follower

  beforeEach(() => {
    vi.useFakeTimers()
    fake.setTimeout = setTimeout
    fake.scrollY = 0
    vi.stubGlobal('window', fake)
    vi.stubGlobal('document', { documentElement: { scrollHeight: 5000, clientWidth: 985 } })
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    follower = new Follower()
  })
  afterEach(() => {
    follower.destroy()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('does not take its own scrolling for the reader’s', () => {
    follower.scrollBy(300, true)
    expect(fake.scrollY).toBe(300)
    expect(follower.paused).toBe(false)
  })

  it.each(['wheel', 'touchmove', 'scroll'])('pauses for 5 s after the reader’s %s', (type) => {
    follower.scrollBy(300, true)
    vi.advanceTimersByTime(200) // its own scrolling has ended
    fake.dispatchEvent(new Event(type))
    expect(follower.paused).toBe(true)
    vi.advanceTimersByTime(4900)
    expect(follower.paused).toBe(true)
    vi.advanceTimersByTime(200)
    expect(follower.paused).toBe(false)
  })

  it('pauses when the reader takes the scrollbar during its own scroll', () => {
    follower.scrollBy(300, true)
    fake.dispatchEvent(Object.assign(new Event('pointerdown'), { clientX: 400 })) // on the page
    expect(follower.paused).toBe(false)
    fake.dispatchEvent(Object.assign(new Event('pointerdown'), { clientX: 990 })) // on the scrollbar
    expect(follower.paused).toBe(true)
  })

  it('pauses when the page moves away from where its own scroll was going', () => {
    follower.scrollBy(1000, true)
    fake.scrollTo({ top: 1000 })
    expect(follower.paused).toBe(false)
    fake.scrollTo({ top: 700 })
    expect(follower.paused).toBe(true)
  })

  it('resumes at once when asked', () => {
    fake.dispatchEvent(new Event('wheel'))
    follower.resume()
    expect(follower.paused).toBe(false)
  })
})
