import { describe, expect, it } from 'vitest'
import { KOKORO_VOICES, splitForVoice, systemVoices } from '../../src/tts/voices'

const voice = (name: string, lang = 'en-US', localService = true, voiceURI = name) =>
  ({ name, lang, localService, voiceURI, default: false }) as SpeechSynthesisVoice
const labels = (...list: SpeechSynthesisVoice[]) => systemVoices(list).map((v) => v.label)

describe('systemVoices', () => {
  it('hides low-quality, novelty and non-English voices', () => {
    const list = ['eSpeak English', 'Samantha Compact', 'Google US English', 'Zarvox', 'Bad News', 'Grandpa (English (US))', 'Samantha'].map((n) => voice(n))
    expect(labels(...list, voice('Thomas', 'fr-FR'))).toEqual(['Samantha (US)'])
  })

  it('keeps what there is when every voice is low quality, novelties last of all', () => {
    expect(labels(voice('eSpeak English'), voice('Zarvox'))).toEqual(['eSpeak English (US)'])
    expect(labels(voice('Zarvox'), voice('Bells'))).toEqual(['Zarvox (US)', 'Bells (US)'])
    expect(labels()).toEqual([])
  })

  it('puts the best voices first and keeps the order otherwise', () => {
    const list = [voice('Samantha'), voice('Daniel', 'en-GB'), voice('Ava (Premium)'), voice('Microsoft Aria Online (Natural) - English (United States)', 'en-US', false)]
    expect(labels(...list)).toEqual(['Ava, premium (US)', 'Aria, natural (US) · online', 'Samantha (US)', 'Daniel (UK)'])
    expect(systemVoices([voice('Samantha'), voice('Microsoft Aria Online (Natural)', 'en-US', false)])[0]).toEqual({
      id: 'Microsoft Aria Online (Natural)', label: 'Aria, natural (US) · online', engine: 'system', online: true,
    })
  })

  it('names the region unless the name already does', () => {
    expect(labels(voice('Karen', 'en-AU'), voice('Samantha (English (United States))'), voice('English United Kingdom', 'en_GB'), voice('Moira', 'en')))
      .toEqual(['Karen (Australia)', 'Samantha (US)', 'English United Kingdom', 'Moira'])
  })

  it('lists a voice the browser reports twice only once', () => {
    const list = systemVoices([voice('Daniel', 'en-GB', true, 'uri:daniel'), voice('Daniel', 'en-GB', true, 'uri:daniel'), voice('Daniel (Enhanced)', 'en-GB', true, 'uri:daniel+')])
    expect(list.map((v) => v.id)).toEqual(['uri:daniel+', 'uri:daniel'])
  })

  it('keeps an English voice that shares its address with one in another language', () => {
    expect(labels(voice('Multi', 'fr-FR', true, 'uri:multi'), voice('Multi', 'en-US', true, 'uri:multi'))).toEqual(['Multi (US)'])
  })
})

it('offers US and UK Kokoro voices, the default first', () => {
  expect(KOKORO_VOICES[0]).toEqual({ id: 'af_heart', label: 'Heart, warm (US, female)', engine: 'kokoro', online: false })
  expect(KOKORO_VOICES.map((v) => v.id)).toEqual(
    ['af_heart', 'af_bella', 'af_nicole', 'am_michael', 'am_fenrir', 'bf_emma', 'bf_isabella', 'bm_george', 'bm_fable'])
  for (const { id, label } of KOKORO_VOICES) {
    expect(label).toMatch(new RegExp(`^\\w+, \\w+ \\(${id[0] === 'a' ? 'US' : 'UK'}, ${id[1] === 'f' ? 'female' : 'male'}\\)$`))
  }
})

describe('splitForVoice', () => {
  const lossless = (text: string, max?: number) => {
    const pieces = splitForVoice(text, max)
    expect(pieces.join('')).toBe(text)
    if (max) for (const p of pieces) expect(p.length).toBeLessThanOrEqual(max)
    return pieces
  }

  it('leaves short text alone', () => {
    expect(splitForVoice('Cells divide, then grow.')).toEqual(['Cells divide, then grow.'])
    expect(splitForVoice('')).toEqual([])
  })

  it('cuts at clause punctuation first', () => {
    expect(lossless('When the light reaches the leaf, the plant makes sugar and oxygen.', 50))
      .toEqual(['When the light reaches the leaf, ', 'the plant makes sugar and oxygen.'])
  })

  it('does not end a piece at an abbreviation or inside a number', () => {
    expect(lossless('The sample that was sent to Dr. Smith weighed 1,234.5 grams in all', 40)[0]).toBe('The sample that was sent to Dr. Smith ')
  })

  it('cuts at spaces when there is no punctuation, without leaving a scrap at the end', () => {
    const pieces = lossless('word '.repeat(21).trim(), 100)
    expect(pieces.every((p) => /^(word ?)+$/.test(p))).toBe(true)
    expect(Math.min(...pieces.map((p) => p.length))).toBeGreaterThan(30)
  })

  it('keeps every word, in order, at any size', () => {
    const text = 'At 3.14 V, Dr. Lee’s  team — (see https://example.org/a/b?c=1) — dosed 1,000,000 cells;\nthen: “Stop!” Methionylthreonylthreonylglutaminylarginine won.'
    for (let max = 1; max <= text.length + 1; max++) lossless(text, max)
  })

  it('cuts a word only when the word alone is too long', () => {
    expect(lossless(`tiny ${'x'.repeat(90)} end`, 100).some((p) => p.includes('x'.repeat(90)))).toBe(true)
    expect(lossless('x'.repeat(250), 100).length).toBeGreaterThan(2)
    expect(lossless('a'.repeat(95) + '/' + 'b'.repeat(95), 100)[0]).toBe('a'.repeat(95) + '/')
  })

  it('never cuts through a character', () => {
    for (const p of splitForVoice('😀'.repeat(20) + 'e\u0301'.repeat(20), 7)) expect(p).not.toMatch(/^[\uDC00-\uDFFF\u0301]|[\uD800-\uDBFF]$/)
  })
})
