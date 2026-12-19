import { afterEach, expect, it, vi } from 'vitest'
import { guardPage, keepAwake } from '../../src/export/page'

afterEach(() => vi.unstubAllGlobals())
const settle = () => new Promise((r) => setTimeout(r))

function setup(request?: () => Promise<unknown>) {
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  vi.stubGlobal('document', page)
  vi.stubGlobal('navigator', request ? { wakeLock: { request } } : {})
  return page
}

it('keeps the screen on until the export is over, also after the tab was hidden', async () => {
  const locks: { release: ReturnType<typeof vi.fn> }[] = []
  const page = setup(async () => (locks.push({ release: vi.fn(async () => {}) }), locks.at(-1)))
  const over = new AbortController()
  keepAwake(over.signal)
  await settle()
  expect(locks).toHaveLength(1)
  page.visibilityState = 'hidden'
  page.dispatchEvent(new Event('visibilitychange'))
  expect(locks).toHaveLength(1)
  page.visibilityState = 'visible'
  page.dispatchEvent(new Event('visibilitychange'))
  await settle()
  expect(locks).toHaveLength(2)
  over.abort()
  expect(locks[1].release).toHaveBeenCalledTimes(1)
  page.dispatchEvent(new Event('visibilitychange'))
  expect(locks).toHaveLength(2)
})

it('lets go of a lock that comes after the end, and does without one', async () => {
  const release = vi.fn(async () => {})
  setup(async () => ({ release }))
  const over = new AbortController()
  keepAwake(over.signal)
  over.abort()
  await settle()
  expect(release).toHaveBeenCalledTimes(1)
  setup()
  keepAwake(new AbortController().signal)
  setup(async () => { throw new Error('low battery') })
  keepAwake(new AbortController().signal)
  await settle()
})

it('asks before the page is left until the export is over, also in older browsers', () => {
  const page = new EventTarget()
  vi.stubGlobal('window', page)
  const over = new AbortController()
  guardPage(over.signal)
  const leave = () => {
    let shown: unknown = ''
    const event = new Event('beforeunload', { cancelable: true })
    Object.defineProperty(event, 'returnValue', { get: () => shown, set: (v) => (shown = v) })
    page.dispatchEvent(event)
    return { prevented: event.defaultPrevented, asks: !!shown }
  }
  expect(leave()).toEqual({ prevented: true, asks: true })
  over.abort()
  expect(leave()).toEqual({ prevented: false, asks: false })
})
