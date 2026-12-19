import { DEFAULT_SETTINGS, RATE, type Settings, type SettingsChange } from '../player/listening'
import type { WordRef } from '../text/types'
import { KOKORO_VOICES } from '../tts/voices'

/** Everything that is remembered for all documents. */
export interface SavedSettings extends Settings { skipHeaders: boolean }

const SETTINGS = 'pdfnarrator:settings:v1'
const RESUME = 'pdfnarrator:resume:'
const MAX_RESUME = 50

/** Storage can be blocked, full or missing. The app then works without it. */
function attempt<T>(use: () => T): T | undefined {
  try {
    return use()
  } catch {
    return undefined
  }
}

/** The fields of a stored entry, none if it is missing or broken. */
function read(key: string): Record<string, unknown> {
  return attempt(() => Object(JSON.parse(localStorage.getItem(key) ?? '{}'))) ?? {}
}

export function loadSettings(): SavedSettings {
  const { prefer, naturalId, deviceId, rate, slow, skipHeaders } = read(SETTINGS)
  return {
    prefer: prefer === 'natural' || prefer === 'device' ? prefer : DEFAULT_SETTINGS.prefer,
    naturalId: KOKORO_VOICES.find((v) => v.id === naturalId)?.id ?? DEFAULT_SETTINGS.naturalId,
    deviceId: typeof deviceId === 'string' ? deviceId : DEFAULT_SETTINGS.deviceId,
    rate: typeof rate === 'number' && rate >= RATE.min && rate <= RATE.max ? rate : DEFAULT_SETTINGS.rate,
    slow: typeof slow === 'boolean' ? slow : DEFAULT_SETTINGS.slow,
    skipHeaders: typeof skipHeaders === 'boolean' ? skipHeaders : true,
  }
}

/** Writes only what was changed here. The rest stays as it is stored, which may be newer: another tab can have saved it. */
export function saveSettings(change: SettingsChange | Pick<SavedSettings, 'skipHeaders'>) {
  attempt(() => localStorage.setItem(SETTINGS, JSON.stringify({ ...read(SETTINGS), ...change })))
}

/** Tells documents apart by their content: the SHA-256 of the bytes, as hex. Rejects where the browser offers no hashing. */
export async function fileKey(data: ArrayBuffer): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  return [...hash].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Remembers the word where a document is being read. Runs at every sentence. */
export function saveResume(key: string, { page, item, offset }: WordRef) {
  attempt(() => {
    if (localStorage.getItem(RESUME + key) === null) makeRoom()
    localStorage.setItem(RESUME + key, JSON.stringify({ page, item, offset, at: Date.now() }))
  })
}

export function loadResume(key: string): WordRef | null {
  const { page, item, offset } = read(RESUME + key)
  const isIndex = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0
  return isIndex(page) && isIndex(item) && isIndex(offset) ? { page, item, offset } : null
}

export function clearResume(key: string) {
  attempt(() => localStorage.removeItem(RESUME + key))
}

/** Forgets the documents read longest ago, so that one more fits. */
function makeRoom() {
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter((k) => k.startsWith(RESUME))
  const lastRead = (k: string) => Number(read(k).at) || 0
  const newestFirst = keys.map((k) => ({ k, at: lastRead(k) })).sort((a, b) => b.at - a.at)
  for (const { k } of newestFirst.slice(MAX_RESUME - 1)) localStorage.removeItem(k)
}
