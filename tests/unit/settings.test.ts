import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Bookmark } from '../../src/storage/bookmark'
import { clearResume, fileKey, loadResume, loadSettings, saveResume, saveSettings } from '../../src/storage/settings'

const SETTINGS = 'pdfnarrator:settings:v1'
const RESUME = 'pdfnarrator:resume:'
const DEFAULTS = { prefer: 'natural', naturalId: 'af_heart', deviceId: null, rate: 1, slow: false, skipHeaders: true }
const place = (page: number, item = 0, offset = 0) => ({ page, item, offset })

/** What a browser's localStorage does, new for each test. */
class MemoryStorage {
  items = new Map<string, string>()
  get length() { return this.items.size }
  key(i: number) { return [...this.items.keys()][i] ?? null }
  getItem(k: string) { return this.items.get(k) ?? null }
  setItem(k: string, v: string) { this.items.set(k, v) }
  removeItem(k: string) { this.items.delete(k) }
}
let storage: MemoryStorage
beforeEach(() => {
  storage = new MemoryStorage()
  vi.stubGlobal('localStorage', storage)
  vi.useFakeTimers({ toFake: ['Date'], now: 1000 })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('settings', () => {
  it('has defaults when nothing usable is stored', () => {
    expect(loadSettings()).toEqual(DEFAULTS)
    for (const bad of ['', '{', 'null', '[]', '7', '"x"']) {
      storage.setItem(SETTINGS, bad)
      expect(loadSettings()).toEqual(DEFAULTS)
    }
  })

  it('gives back what was saved', () => {
    const mine = { prefer: 'device', naturalId: 'bm_george', deviceId: 'dan', rate: 1.4, slow: true, skipHeaders: false } as const
    saveSettings(mine)
    expect([...storage.items.keys()]).toEqual([SETTINGS])
    expect(loadSettings()).toEqual(mine)
  })

  it('writes only what changed, over what another tab has saved meanwhile', () => {
    const choice = { prefer: 'device', naturalId: 'af_bella', deviceId: 'aria' } as const
    saveSettings(choice)
    saveSettings({ ...choice, prefer: 'natural' }) // another tab
    saveSettings({ rate: 1.5 })
    saveSettings({ skipHeaders: false })
    saveSettings({ slow: true })
    expect(loadSettings()).toEqual({ prefer: 'natural', naturalId: 'af_bella', deviceId: 'aria', rate: 1.5, skipHeaders: false, slow: true })
  })

  it('writes nothing but the change itself', () => {
    saveSettings({ slow: true })
    expect(JSON.parse(storage.getItem(SETTINGS)!)).toEqual({ slow: true })
    storage.setItem(SETTINGS, '{"prefer":"natural","naturalId":"af_bella","deviceId":"aria"}')
    saveSettings({ slow: false })
    expect(JSON.parse(storage.getItem(SETTINGS)!)).toEqual({ prefer: 'natural', naturalId: 'af_bella', deviceId: 'aria', slow: false })
  })

  it('replaces only the fields that are wrong', () => {
    const good = { prefer: 'device', naturalId: 'bm_george', deviceId: 'dan', rate: 1.4, slow: true, skipHeaders: false }
    const wrong: Record<string, unknown[]> = {
      prefer: ['other', 1], naturalId: ['zz_nobody', null], deviceId: [5, {}], rate: [0.4, 2.1, '1.4', null], slow: ['yes', 1], skipHeaders: [0, null],
    }
    for (const [field, values] of Object.entries(wrong)) {
      for (const value of values) {
        storage.setItem(SETTINGS, JSON.stringify({ ...good, [field]: value, extra: 1 }))
        expect(loadSettings()).toEqual({ ...good, [field]: DEFAULTS[field as keyof typeof DEFAULTS] })
      }
    }
  })
})

describe('fileKey', () => {
  it('is the SHA-256 of the bytes, and leaves them usable', async () => {
    const abc = new TextEncoder().encode('abc').buffer as ArrayBuffer
    const key = await fileKey(abc)
    expect(key).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(await fileKey(abc.slice(0))).toBe(key)
    expect(await fileKey(new Uint8Array([1]).buffer)).not.toBe(key)
    expect(abc.byteLength).toBe(3)
  })
})

describe('resume', () => {
  it('round-trips a place, storing nothing but the place and the time', () => {
    saveResume('a', place(2, 14, 5))
    expect(loadResume('a')).toEqual(place(2, 14, 5))
    expect(loadResume('b')).toBeNull()
    expect(JSON.parse(storage.getItem(`${RESUME}a`)!)).toEqual({ page: 2, item: 14, offset: 5, at: 1000 })
    clearResume('a')
    expect(loadResume('a')).toBeNull()
  })

  it('ignores entries that make no sense', () => {
    for (const bad of ['{', 'null', '{}', '{"page":1,"item":2}', '{"page":-1,"item":0,"offset":0}', '{"page":1.5,"item":0,"offset":0}', '{"page":"1","item":0,"offset":0}']) {
      storage.setItem(`${RESUME}a`, bad)
      expect(loadResume('a')).toBeNull()
    }
  })

  it('keeps the 50 used most recently and touches no other keys', () => {
    storage.setItem('other-app', 'x')
    saveSettings({ ...loadSettings(), rate: 1.5 })
    for (let i = 0; i < 50; i++) {
      vi.setSystemTime(2000 + i)
      saveResume(`k${i}`, place(i))
    }
    vi.setSystemTime(3000)
    saveResume('k0', place(9)) // used again, so no longer the oldest
    storage.setItem(`${RESUME}broken`, '{')
    saveResume('new', place(1))
    expect(storage.length).toBe(52)
    for (const gone of ['broken', 'k1']) expect(storage.getItem(`${RESUME}${gone}`)).toBeNull()
    for (const kept of ['k0', 'k2', 'k49', 'new']) expect(loadResume(kept)).not.toBeNull()
    expect(storage.getItem('other-app')).toBe('x')
    expect(loadSettings().rate).toBe(1.5)
  })

  it('looks through the other entries only for a document that is new', () => {
    saveResume('a', place(1))
    const looked = vi.spyOn(storage, 'key')
    saveResume('a', place(2))
    expect(looked).not.toHaveBeenCalled()
  })
})

it('works without storage, silently', () => {
  const full = new MemoryStorage()
  full.setItem = () => { throw new DOMException('full', 'QuotaExceededError') }
  const useAll = () => {
    saveSettings({ ...DEFAULTS, prefer: 'natural' })
    expect(loadSettings()).toEqual(DEFAULTS)
    saveResume('a', place(1))
    expect(loadResume('a')).toBeNull()
    clearResume('a')
  }
  vi.stubGlobal('localStorage', full)
  useAll()
  vi.stubGlobal('localStorage', undefined)
  useAll()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new DOMException('blocked', 'SecurityError') } })
  useAll()
})

describe('Bookmark', () => {
  it('finds the place from the last visit, and leaves it until something is read', async () => {
    saveResume('a', place(4))
    const mark = new Bookmark(Promise.resolve('a'))
    expect(await mark.found).toEqual(place(4))
    expect(loadResume('a')).toEqual(place(4))
    mark.save(place(5))
    expect(loadResume('a')).toEqual(place(5))
    mark.save(null)
    expect(loadResume('a')).toBeNull()
  })

  it('keeps what was read before the key was known, and then has nothing to offer', async () => {
    saveResume('a', place(4))
    let known = (_: string) => {}
    const mark = new Bookmark(new Promise((resolve) => (known = resolve)))
    mark.save(place(1))
    mark.save(place(2))
    expect(loadResume('a')).toEqual(place(4))
    known('a')
    expect(await mark.found).toBeNull()
    expect(loadResume('a')).toEqual(place(2))
  })

  it('does nothing when there is no key', async () => {
    const mark = new Bookmark(Promise.reject(new Error('no crypto here')))
    mark.save(place(1))
    expect(await mark.found).toBeNull()
    mark.save(place(2))
    expect(storage.length).toBe(0)
  })
})
