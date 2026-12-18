import type { Voice } from './types'

const kokoro = (id: string, label: string): Voice => ({ id, label, engine: 'kokoro', online: false })

/** The natural voices on offer. The first is the default. */
export const KOKORO_VOICES: Voice[] = [
  kokoro('af_heart', 'Heart, warm (US, female)'),
  kokoro('af_bella', 'Bella, lively (US, female)'),
  kokoro('af_nicole', 'Nicole, whispery (US, female)'),
  kokoro('am_michael', 'Michael, calm (US, male)'),
  kokoro('am_fenrir', 'Fenrir, deep (US, male)'),
  kokoro('bf_emma', 'Emma, clear (UK, female)'),
  kokoro('bf_isabella', 'Isabella, gentle (UK, female)'),
  kokoro('bm_george', 'George, steady (UK, male)'),
  kokoro('bm_fable', 'Fable, expressive (UK, male)'),
]

const LOW_QUALITY = /compact|eSpeak|Google (?!.*Natural)/i
const HIGH_QUALITY = /Natural|Enhanced|Premium|Neural/i

/** Apple's joke voices, and the robotic ones it keeps for old times' sake. */
const NOVELTY = new Set(
  ('Albert,Bad News,Bahh,Bells,Boing,Bubbles,Cellos,Deranged,Good News,Hysterical,Jester,Organ,Pipe Organ,Superstar,' +
    'Trinoids,Whisper,Wobble,Zarvox,Fred,Junior,Kathy,Ralph,Eddy,Flo,Grandma,Grandpa,Reed,Rocko,Sandy,Shelley').split(','),
)

/** "Samantha (English (United States))" → "Samantha" */
const baseName = (name: string) => name.replace(/ *\(.*| +- .*/, '')

function label({ name, lang, localService }: SpeechSynthesisVoice): string {
  const short = baseName(name).replace(/^Microsoft /, '').replace(/ Online$/, '') || name
  const quality = name.match(HIGH_QUALITY)?.[0].toLowerCase()
  const code = lang.split(/[-_]/)[1]?.toUpperCase() ?? ''
  const country = /^[A-Z]{2}$/.test(code) ? new Intl.DisplayNames('en', { type: 'region' }).of(code)! : ''
  const region = { US: 'US', GB: 'UK' }[code] ?? country
  const named = [region, country].some((r) => r && ` ${short} `.includes(` ${r} `))
  return (
    short +
    (quality && !short.toLowerCase().includes(quality) ? `, ${quality}` : '') +
    (region && !named ? ` (${region})` : '') +
    (localService ? '' : ' · online')
  )
}

/** The device's English voices worth offering, best first. */
export function systemVoices(list: SpeechSynthesisVoice[]): Voice[] {
  const unlessNoneRemain = (from: SpeechSynthesisVoice[], keep: (v: SpeechSynthesisVoice) => boolean) => {
    const kept = from.filter(keep)
    return kept.length ? kept : from
  }
  const english = list.filter((v) => /^en/i.test(v.lang))
  let voices = english.filter((v, i) => english.findIndex((o) => o.voiceURI === v.voiceURI) === i)
  voices = unlessNoneRemain(voices, (v) => !NOVELTY.has(baseName(v.name)))
  voices = unlessNoneRemain(voices, (v) => !LOW_QUALITY.test(v.name))
  return voices
    .sort((a, b) => Number(HIGH_QUALITY.test(b.name)) - Number(HIGH_QUALITY.test(a.name)))
    .map((v) => ({ id: v.voiceURI, label: label(v), engine: 'system', online: !v.localService }))
}

/**
 * Characters per piece for Kokoro, which reads at most 510 sounds and silently drops the rest.
 * Prose needs 1.1 to 1.2 per character. Numbers need up to 5, so the worker checks each piece and
 * has it split again if needed (see speech.ts).
 */
const KOKORO_CHARS = 300

// Where a piece may end, best first. A full stop counts only after a whole word, not after "Dr.".
const CLAUSE_END = /(?:[,;:!?…—–]|[a-z]{4}\.)["'”’)\]]*\s+|[—…]/g
const SPACE = /\s+/g
const PART_END = /[^\p{L}\p{N}\p{M}\s]+/gu // inside a web address or formula

/**
 * Cuts text into pieces of at most `maxChars` (or one character, if that is longer). Every
 * character is kept, spaces included, so `pieces.join('')` is the original text.
 */
export function splitForVoice(text: string, maxChars = KOKORO_CHARS): string[] {
  const pieces: string[] = []
  let rest = text
  while (rest.length > maxChars) {
    // Near the end, aim for two similar halves: a word or two alone sounds odd.
    const aim = rest.length < maxChars * 1.5 ? Math.ceil(rest.length * 0.6) : maxChars
    const cut =
      lastEnd(rest, CLAUSE_END, aim, aim / 3) ||
      lastEnd(rest, SPACE, aim) ||
      lastEnd(rest, SPACE, maxChars) ||
      lastEnd(rest, PART_END, maxChars) ||
      characterEnd(rest, maxChars)
    pieces.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  if (rest) pieces.push(rest)
  return pieces
}

/** Where the last match that ends between `min` and `max` ends, or 0. */
function lastEnd(text: string, pattern: RegExp, max: number, min = 1): number {
  const ends = [...text.slice(0, max).matchAll(pattern)].map((m) => m.index + m[0].length)
  return ends.findLast((end) => end >= min && startsCharacter(text, end)) ?? 0
}

/** The last place up to `max` that is between two characters as people see them. */
function characterEnd(text: string, max: number): number {
  for (let end = Math.floor(max); end > 0; end--) if (startsCharacter(text, end)) return end
  let end = 1
  while (end < text.length && !startsCharacter(text, end)) end++
  return end
}

const startsCharacter = (text: string, at: number) => !/^[\uDC00-\uDFFF\p{M}\u200D]/u.test(text.slice(at, at + 2))
