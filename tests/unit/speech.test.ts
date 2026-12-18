import { describe, expect, it, vi } from 'vitest'
import { hasEndlessWord, isPronounceable, joinSpeech, SAMPLE_RATE, speakText, TooLongError } from '../../src/tts/speech'

const tone = (seconds: number, level = 0.5) => new Float32Array(Math.round(seconds * SAMPLE_RATE)).fill(level)
const never = () => false

describe('speakText', () => {
  it('speaks long text in pieces and returns all of it', async () => {
    const said: string[] = []
    const text = 'the cell divides and grows '.repeat(40)
    const samples = await speakText(text, async (p) => (said.push(p), tone(p.length / 100)), never)
    expect(said.length).toBeGreaterThan(2)
    expect(said.join('')).toBe(text)
    expect(samples.length).toBeCloseTo((text.length / 100) * SAMPLE_RATE, -2)
  })

  it('splits further, in order, when a piece has too many sounds', async () => {
    const said: string[] = []
    const text = '1234567 '.repeat(30).trim()
    await speakText(text, async (p) => {
      if (p.length > 50) throw new TooLongError()
      said.push(p)
      return tone(0.1)
    }, never)
    expect(said.join('')).toBe(text)
  })

  it('gives up on a character that cannot be split rather than looping', async () => {
    await expect(speakText('😀', async () => { throw new TooLongError() }, never)).rejects.toThrow(TooLongError)
  })

  it('returns a short silence when there is nothing to say', async () => {
    for (const text of ['', '  ', '…']) {
      const samples = await speakText(text, async () => null, never)
      expect(samples.length).toBeGreaterThan(0)
      expect(samples.every((s) => s === 0)).toBe(true)
    }
  })

  it('rejects broken sound', async () => {
    await expect(speakText('Hello.', async () => new Float32Array([0, NaN]), never)).rejects.toThrow('broken sound')
    await expect(speakText('Hello.', async () => new Float32Array([0, Infinity]), never)).rejects.toThrow('broken sound')
  })

  it('stops between pieces once cancelled', async () => {
    let cancelled = false
    const generate = vi.fn(async () => ((cancelled = true), tone(0.1)))
    await expect(speakText('the cell divides '.repeat(60), generate, () => cancelled)).rejects.toThrow()
    expect(generate).toHaveBeenCalledTimes(1)
  })
})

describe('joinSpeech', () => {
  const padded = (level = 0.5) => Float32Array.from([...tone(0.5, 0), ...tone(1, level), ...tone(0.5, 0)])

  it('leaves a single piece exactly as it is', () => {
    const piece = padded()
    expect(joinSpeech([piece])).toEqual(piece)
  })

  it('shortens only the silence between pieces', () => {
    const joined = joinSpeech([padded(), padded()])
    expect(joined.filter((s) => s !== 0).length).toBe(2 * SAMPLE_RATE)
    expect(joined.length / SAMPLE_RATE).toBeGreaterThan(3.05)
    expect(joined.length / SAMPLE_RATE).toBeLessThan(3.25)
    expect(joined.slice(0, SAMPLE_RATE / 2).every((s) => s === 0)).toBe(true)
  })

  it('does not stretch a gap that is already short, or drop a quiet piece', () => {
    expect(joinSpeech([tone(1), tone(1)]).length).toBe(2 * SAMPLE_RATE)
    expect(joinSpeech([tone(1), tone(1, 0), tone(1)]).length).toBe(3 * SAMPLE_RATE)
  })
})

describe('checks on what the model is about to say', () => {
  it('knows when there is nothing to pronounce', () => {
    for (const phonemes of ['', '…', '.,;', '«»', 'ˈˌ']) expect(isPronounceable(phonemes)).toBe(false)
    for (const phonemes of ['pɚsˈɛnt', 'ˈeɪ', 'ʔ']) expect(isPronounceable(phonemes)).toBe(true)
  })

  it('spots a word that has lost its end, but not a long sentence or a long real word', () => {
    expect(hasEndlessWord('sˈɛvəntˈuːnˈaɪn'.repeat(12))).toBe(true)
    expect(hasEndlessWord('ˈælfə'.repeat(29).slice(0, 142))).toBe(true) // as measured for a run of α that lost letters
    expect(hasEndlessWord('ðə sˈɛl dᵻvˈaɪdz, '.repeat(30))).toBe(false)
    expect(hasEndlessWord('nˌuːmənˌoʊltɹɐmˌaɪkɹəskˌɑːpɪksˌɪlɪkˌɑːvəlkˌænəkˌoʊnɪˈoʊsɪs')).toBe(false)
  })
})
