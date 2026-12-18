import { expect, type Page } from '@playwright/test'
import { fixture, wordCentres } from './pdfs'

interface Spoken { text: string; voiceId: string }
export type Hooks = { __spoken?: Spoken[]; __synth?: Spoken[]; __reading?: string; __audio: HTMLAudioElement[]; __said: string[] }

export const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
export const play = (page: Page) => button(page, 'Play').click()
export const spoken = (page: Page) => page.evaluate(() => ((window as unknown as Hooks).__spoken ?? []).map((c) => c.text))
export const spokenWith = (page: Page) => page.evaluate(() => ((window as unknown as Hooks).__spoken ?? []).map((c) => c.voiceId))
export const reading = (page: Page) => page.evaluate(() => (window as unknown as Hooks).__reading)
export const markedWord = (page: Page) => page.evaluate(() => [...(CSS.highlights.get('reading-word') ?? [])].map((r) => (r as Range).toString()).join(''))
export const speed = (page: Page, value: string) => page.getByRole('slider', { name: 'Speed' }).fill(value)
/** Sound elements that are making sound right now. */
export const sounding = (page: Page) => page.evaluate(() => (window as unknown as Hooks).__audio.filter((a) => !a.paused && !a.ended && a.duration > 0.11).length)
export const audio = (page: Page) => page.evaluate(() => {
  const { currentTime, playbackRate, paused, preservesPitch } = (window as unknown as Hooks).__audio.at(-1)!
  return { currentTime, playbackRate, paused, preservesPitch }
})

export const FIRST = ['Biology notes cover how living things grow and change.', 'Cells are the basic unit of life, and every organism is made of one or more of them.']
const notesLineY = (n: number) => 792 * 0.08 + 40 + n * 18 - 4

/** Keeps every sound element the app makes, since they are never part of the page. Call before opening it. */
export const watchAudio = (page: Page) => page.addInitScript(() => {
  const w = window as unknown as Hooks
  w.__audio = []
  const Original = window.Audio
  window.Audio = function () {
    const a = new Original()
    w.__audio.push(a)
    return a
  } as unknown as typeof Audio
})

export async function openNotes(page: Page, query = '?engine=fake') {
  await page.goto(`./${query}`)
  await page.locator('input[type=file]').setInputFiles(fixture('notes.pdf'))
  await expect(page.getByTestId('page-0').locator('[data-item]').first()).toBeAttached()
}

/** Clicks a word of a line in notes.pdf. */
export async function clickWord(page: Page, n: number, line: number, text: string, word: string) {
  const { x } = (await wordCentres(text, 72, 12)).find((w) => w.word === word)!
  const sheet = page.getByTestId(`page-${n}`)
  await sheet.scrollIntoViewIfNeeded()
  await expect(sheet.locator('[data-item]').first()).toBeAttached()
  const scale = (await sheet.boundingBox())!.width / 612
  await sheet.click({ position: { x: x * scale, y: notesLineY(line) * scale } })
}
