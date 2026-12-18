import { useCallback, useEffect, useRef, useState } from 'react'
import type { Listening, ListeningState } from '../player/listening'
import { Player } from '../player/Player'
import { voiceProblem } from '../player/problems'
import type { DocText } from '../text'
import { MODEL_MB } from '../tts/kokoroModel'
import type { Voice } from '../tts/types'
import { PlayIcon, StopIcon } from './icons'

export const SLOW = 'Natural voices are slow on this device. Best results: make the MP3 on a faster computer.'

const SAMPLE = 'This is how I sound when I read to you.'
const SAMPLE_DOC: DocText = {
  pageCount: 1, skippedLines: 0,
  sentences: [{ paragraphEnd: false, words: SAMPLE.split(' ').map((spoken) => ({ spoken, refs: [] })) }],
}

export const GetVoicesButton = ({ listening }: { listening: Listening }) => (
  <button type="button" className="solid-button" onClick={() => listening.download()}>
    Get natural voices ({MODEL_MB.webgpu} MB, one time)
  </button>
)

export const RetryNaturalButton = ({ listening }: { listening: Listening }) => (
  <button type="button" className="quiet-button" onClick={() => void listening.retryNatural()}>Try again</button>
)

interface Props {
  listening: Listening
  voices: ListeningState
  /** Whether the document is being read, which ends a preview. */
  reading: boolean
  skipHeaders: boolean
  onSkipHeaders: (skip: boolean) => void
  /** Called before a preview makes a sound. */
  onPreview: () => void
  /** `refocus` is true when the reader closed it, rather than clicking somewhere else. */
  onClose: (refocus: boolean) => void
}

export function SettingsPanel({ listening, voices, reading, skipHeaders, onSkipHeaders, onPreview, onClose }: Props) {
  const panel = useRef<HTMLDivElement>(null)
  const preview = usePreview(listening, voices.rate)
  const { naturalVoices, deviceVoices, natural } = voices
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  })

  useEffect(() => {
    const first = panel.current!.querySelector<HTMLElement>('input[type=radio]:checked') ?? panel.current!.querySelector<HTMLElement>('button')
    first?.focus()
    const outside = (e: PointerEvent) => {
      if (!(e.target as Element).closest('.player')) close.current(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [])

  // The download button goes away when it is pressed. Keep the keyboard in here.
  useEffect(() => {
    if (document.activeElement === document.body) panel.current!.focus()
  }, [natural])

  const { stop } = preview
  useEffect(() => {
    if (reading) stop()
  }, [reading, stop])

  const list = (items: Voice[]) => (
    <ul className="voice-list">
      {items.map((voice) => {
        const playing = preview.voiceId === voice.id
        return (
          <li key={voice.id} className="voice">
            <label className="choice">
              <input type="radio" name="voice" checked={voices.voiceId === voice.id} onChange={() => listening.choose(voice.id)} />
              <span>{voice.label}</span>
            </label>
            <button
              type="button" className="bar-button" aria-label={playing ? `Stop ${voice.label}` : `Preview ${voice.label}`}
              onClick={() => {
                if (playing) return stop()
                onPreview()
                preview.start(voice.id)
              }}
            >
              {playing ? <StopIcon size={20} /> : <PlayIcon size={20} />}
            </button>
          </li>
        )
      })}
    </ul>
  )

  return (
    <div
      ref={panel} tabIndex={-1} className="picker" role="dialog" aria-label="Settings"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose(true)
      }}
    >
      <div className="picker-top">
        <h2>Settings</h2>
        <button type="button" className="quiet-button" onClick={() => onClose(true)}>Close</button>
      </div>
      <label className="choice">
        <input type="checkbox" checked={skipHeaders} onChange={(e) => onSkipHeaders(e.target.checked)} />
        <span>Skip headers and page numbers</span>
      </label>
      {preview.problem && <p role="alert" className="picker-note picker-problem">{preview.problem}</p>}

      {natural !== 'unsupported' && natural !== 'checking' && (
        <fieldset>
          <legend>Natural voices</legend>
          {natural === 'ready' && voices.slow && <p className="picker-note">{SLOW}</p>}
          {natural === 'ready' ? list(naturalVoices) : <NaturalOffer listening={listening} voices={voices} />}
        </fieldset>
      )}
      <fieldset>
        <legend>Device voices</legend>
        {deviceVoices.length ? list(deviceVoices) : <p className="picker-note">No English voices found.</p>}
        {deviceVoices.some((v) => v.online) && (
          <p className="picker-note">A voice marked online sends the text it reads to the company that provides it.</p>
        )}
      </fieldset>
    </div>
  )
}

function NaturalOffer({ listening, voices: { natural, problem, voiceId } }: { listening: Listening; voices: ListeningState }) {
  if (natural === 'downloading') return <p className="picker-note">Downloading.{voiceId !== null && ' You can keep listening meanwhile.'}</p>
  if (natural === 'starting') return <p className="picker-note">Getting them ready.</p>
  if (natural === 'slow') {
    return (
      <div className="picker-offer">
        <p className="picker-note">{SLOW}</p>
        <RetryNaturalButton listening={listening} />
      </div>
    )
  }
  return (
    <div className="picker-offer">
      <p className="picker-note">
        {natural === 'failed' ? problem : 'US and UK voices that sound much more like a person. They run on this device, so your PDF stays here.'}
      </p>
      <GetVoicesButton listening={listening} />
    </div>
  )
}

/** Speaks a short sample, one voice at a time. */
function usePreview(listening: Listening, rate: number) {
  const player = useRef<Player | null>(null)
  const [voiceId, setVoiceId] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  const stop = useCallback(() => {
    player.current?.destroy()
    player.current = null
    setVoiceId(null)
  }, [])
  useEffect(() => stop, [stop])

  const start = (id: string) => {
    stop()
    setProblem(null)
    const next = (player.current = new Player(SAMPLE_DOC, listening.engineOf(id), { voiceId: id, rate }))
    next.addEventListener('error', (e) => setProblem(voiceProblem((e as CustomEvent<Error>).detail, undefined, 'This voice stopped working.')))
    next.addEventListener('state', (e) => {
      if (['paused', 'ended'].includes((e as CustomEvent<string>).detail) && player.current === next) stop()
    })
    setVoiceId(id)
    next.resume()
  }
  return { voiceId, problem, start, stop }
}
