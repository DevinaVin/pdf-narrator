import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { RATE, type Listening, type ListeningState } from '../player/listening'
import type { Player, PlayerState } from '../player/Player'
import { MODEL_MB } from '../tts/kokoroModel'
import { NextIcon, PauseIcon, PlayIcon, PreviousIcon, SettingsIcon, TenIcon } from './icons'
import { GetVoicesButton, RetryNaturalButton, SLOW, SettingsPanel } from './SettingsPanel'

interface Props {
  /** Null while there is no voice to read with. */
  player: Player | null
  state: PlayerState
  /** Why reading stopped by itself. */
  problem: string | null
  listening: Listening
  voices: ListeningState
  picking: boolean
  onPicking: (open: boolean) => void
  /** Plays, or asks for a voice first. Also brings the page back to what is read. */
  onPlay: () => void
  onPause: () => void
  /** To go on where an earlier visit stopped. `page` counts from 0. */
  offer: { page: number; onResume: () => void; onStartOver: () => void } | null
  skipHeaders: boolean
  onSkipHeaders: (skip: boolean) => void
}

const STATE_TEXT: Record<PlayerState, string> = { playing: 'Reading', loading: 'Reading', paused: 'Paused', ended: 'End of the document' }

export function PlayerBar({
  player, state, problem, listening, voices, picking, onPicking, onPlay, onPause, offer, skipHeaders, onSkipHeaders,
}: Props) {
  const bar = useRef<HTMLElement>(null)
  const playButton = useRef<HTMLButtonElement>(null)
  const voiceButton = useRef<HTMLButtonElement>(null)
  const active = state === 'playing' || state === 'loading'
  const toggle = () => (active ? onPause() : onPlay())
  const voice = [...voices.naturalVoices, ...voices.deviceVoices].find((v) => v.id === voices.voiceId)
  const speed = `${voices.rate.toFixed(1)}×`

  // Keeps what is being read above the bar, which grows when it has something to say.
  useLayoutEffect(() => {
    const root = document.documentElement
    const measure = () => root.style.setProperty('--bottom-bar', `${bar.current!.offsetHeight}px`)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(bar.current!, { box: 'border-box' })
    return () => {
      observer.disconnect()
      root.style.removeProperty('--bottom-bar')
    }
  }, [])

  useShortcuts({ ' ': toggle, ArrowLeft: () => player?.skip(-10), ArrowRight: () => player?.skip(10) })

  return (
    <section ref={bar} className="player" aria-label="Player">
      {problem && (
        <BarMessage alert text={problem}>
          <button type="button" className="quiet-button" onClick={onPlay}>Try again</button>
        </BarMessage>
      )}
      {offer && (
        <div className="bar-message">
          <p role="status">Resume from page {offer.page + 1}?</p>
          <div className="offer-answers" onClick={() => playButton.current!.focus()}> {/* the answers go away when pressed */}
            <button type="button" className="solid-button" onClick={offer.onResume}>Resume</button>
            <button type="button" className="quiet-button" onClick={offer.onStartOver}>Start over</button>
          </div>
        </div>
      )}
      <VoiceMessage listening={listening} voices={voices} onChoose={() => onPicking(true)} />

      <div className="player-row">
        <label className="speed">
          <span className="speed-name">Speed</span>
          <input
            type="range" min={RATE.min} max={RATE.max} step={RATE.step} value={voices.rate}
            aria-valuetext={speed}
            onChange={(e) => listening.setRate(Number(e.target.value))}
          />
          <span className="speed-value" aria-hidden="true">{speed}</span>
        </label>

        <div className="transport">
          <BarButton name="Previous sentence" onClick={() => player?.prevSentence()}><PreviousIcon /></BarButton>
          <BarButton name="Back 10 seconds" onClick={() => player?.skip(-10)}><TenIcon /></BarButton>
          <button ref={playButton} type="button" className="play-button" aria-label={active ? 'Pause' : 'Play'} aria-busy={state === 'loading'} onClick={toggle}>
            {active ? <PauseIcon size={28} /> : <PlayIcon size={28} />}
          </button>
          <BarButton name="Forward 10 seconds" onClick={() => player?.skip(10)}><TenIcon forward /></BarButton>
          <BarButton name="Next sentence" onClick={() => player?.nextSentence()}><NextIcon /></BarButton>
        </div>

        <button ref={voiceButton} type="button" className="voice-button" aria-expanded={picking} onClick={() => onPicking(!picking)}>
          <span className="voice-button-name"><span className="voice-button-label">Voice: </span>{voice?.label ?? (voices.searching ? 'loading' : 'none')}</span>
          <span className="visually-hidden">, settings</span>
          <SettingsIcon />
        </button>
      </div>
      <p role="status" className="visually-hidden">{player && STATE_TEXT[state]}</p>

      {picking && (
        <SettingsPanel
          listening={listening} voices={voices} reading={active}
          skipHeaders={skipHeaders} onSkipHeaders={onSkipHeaders}
          onPreview={onPause}
          onClose={(refocus) => {
            onPicking(false)
            if (refocus) voiceButton.current?.focus()
          }}
        />
      )}
    </section>
  )
}

const BarButton = ({ name, onClick, children }: { name: string; onClick: () => void; children: ReactNode }) => (
  <button type="button" className="bar-button" aria-label={name} title={name} onClick={onClick}>{children}</button>
)

function BarMessage({ text, alert, children }: { text: string; alert?: boolean; children?: ReactNode }) {
  return (
    <div className={alert ? 'bar-message bar-message-alert' : 'bar-message'}>
      <p role={alert ? 'alert' : undefined}>{text}</p>
      {children}
    </div>
  )
}

/** What the reader should know about voices, whether the settings are open or not. */
function VoiceMessage({ listening, voices, onChoose }: { listening: Listening; voices: ListeningState; onChoose: () => void }) {
  const { natural, slow, progress, problem, voiceId, searching, deviceVoices } = voices
  const [dismissed, setDismissed] = useState<string | null>(null)
  useEffect(() => setDismissed(null), [natural])
  const dismiss = <button type="button" className="quiet-button" onClick={() => setDismissed(natural)}>Dismiss</button>

  if (natural === 'downloading') {
    return (
      <div className="bar-message">
        <label className="download">
          <span>Downloading natural voices (one time)</span>
          <progress value={progress} max={1} />
          <span className="download-size">{Math.round(progress * MODEL_MB.webgpu)} of {MODEL_MB.webgpu} MB</span>
        </label>
        <button type="button" className="quiet-button" onClick={() => listening.cancelDownload()}>Cancel</button>
      </div>
    )
  }
  if (natural === 'failed' && dismissed !== natural) {
    return (
      <BarMessage alert text={problem!}>
        <button type="button" className="quiet-button" onClick={() => listening.download()}>Try again</button>
        {dismiss}
      </BarMessage>
    )
  }
  if (slow && (natural === 'slow' || natural === 'ready') && dismissed !== natural) {
    return (
      <BarMessage text={SLOW}>
        {natural === 'slow' && <RetryNaturalButton listening={listening} />}
        {dismiss}
      </BarMessage>
    )
  }
  if (voiceId !== null || searching || natural === 'checking') return null
  if (natural === 'starting') return <BarMessage text="Getting the natural voices ready." />
  if (deviceVoices.length) {
    return (
      <BarMessage text="Choose a voice to start listening.">
        <button type="button" className="quiet-button" onClick={onChoose}>Choose a voice</button>
      </BarMessage>
    )
  }
  if (natural === 'available') {
    return (
      <BarMessage text="This device has no English voice. Get the natural voices to start listening.">
        <GetVoicesButton listening={listening} />
      </BarMessage>
    )
  }
  return <BarMessage text="This device has no English voice to read with. Add one in its settings, or open this page in another browser." />
}

/** Keys for the whole page, except where a control or a modifier gives them another meaning. */
function useShortcuts(actions: Record<string, () => void>) {
  const latest = useRef(actions)
  // With the render itself: a plain effect can come after the next key press, which would then act on the old state.
  useLayoutEffect(() => {
    latest.current = actions
  })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = latest.current[e.key]
      if (!action || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
      const onSlider = (e.target as Element | null)?.matches?.('input[type=range]')
      // A slider moves with the arrow keys, but Space does nothing there.
      if (!(onSlider && e.key === ' ') && (e.target as Element | null)?.closest?.('input, select, textarea, [contenteditable], .picker, dialog')) return
      // Space presses a button, but the arrow keys do nothing there.
      if (e.key === ' ' && (e.target as Element).closest?.('button, a, summary')) return
      e.preventDefault() // Space would scroll the page
      if (!e.repeat) action()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])
}
