import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Exporter, ExportRequest, ExportState, Plan } from '../export/Exporter'
import { exportVoice, fileNameFor, fileSize, megabytes, modelPlace, timeText } from '../export/facts'
import type { Listening, ListeningState } from '../player/listening'
import { SECS_PER_CHAR, spokenFrom, startFrom } from '../player/timeline'
import { isStart, type DocText, type Position } from '../text'
import { MODEL_MB, VOICE_MB } from '../tts/kokoroModel'
import { KOKORO_VOICES } from '../tts/voices'

const LONG_SECS = 600

interface Props {
  exporter: Exporter
  listening: Listening
  voices: ListeningState
  doc: DocText
  pdfName: string
  position: Position | null
  /** Text is still being added to the document. */
  unfinished?: boolean
}

/** The button that makes an MP3, and its dialog. While an MP3 is being made the button shows how far it is, with the dialog closed too. */
export function Mp3Export(props: Props) {
  const { exporter, doc, unfinished } = props
  const state = useSyncExternalStore(exporter.subscribe, () => exporter.state)
  const [open, setOpen] = useState(false)
  const { step } = state
  const close = () => {
    setOpen(false)
    if (exporter.state.again) exporter.reset() // the next one is about the open document
  }
  // Another document may have nothing to read, but an export that was started stays in reach.
  if (!doc.sentences.length && step === 'idle' && !open) return null
  return (
    <>
      <button type="button" className="quiet-button mp3-button" aria-haspopup="dialog" disabled={unfinished && step === 'idle'} onClick={() => setOpen(true)}>
        {step === 'idle' && 'Download MP3'}
        {step === 'loading' && 'Preparing MP3'}
        {step === 'making' && `MP3 ${percent(state)}%`}
        {step === 'done' && 'MP3 ready'}
        {step === 'failed' && 'MP3 failed'}
      </button>
      {open ? <ExportDialog {...props} state={state} onClose={close} /> : <Progress state={state} />}
    </>
  )
}

const percent = ({ fraction }: ExportState) => Math.floor(fraction * 100)

/** Tells screen readers how it is going, a few times only. Elements outside an open dialog are not read. */
function Progress({ state }: { state: ExportState }) {
  const { step, fileName } = state
  const quarter = Math.floor(state.fraction * 4) * 25
  return (
    <p role="status" className="visually-hidden">
      {step === 'loading' && 'Getting the voice ready for the MP3'}
      {step === 'making' && (quarter ? `MP3 ${quarter} percent made` : 'Making the MP3')}
      {step === 'done' && `${fileName} is ready`}
      {step === 'failed' && 'The MP3 could not be made'}
    </p>
  )
}

function ExportDialog(props: Props & { state: ExportState; onClose: () => void }) {
  const { state, exporter, onClose } = props
  const { again } = state
  const subject = again
    ? { doc: again.doc, pdfName: again.pdfName, position: again.from ?? (again.doc === props.doc ? props.position : null) }
    : props
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const { step, fileName } = state

  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close() // gives the focus back to the button
  }, [])
  // The button that was pressed goes away with each step. Keep the keyboard in here.
  useEffect(() => {
    if (!dialog.current!.contains(document.activeElement) || document.activeElement === dialog.current) heading.current!.focus()
  }, [step])

  const title = { idle: `Download ${fileNameFor(subject.pdfName)}`, loading: `Preparing ${fileName}`, making: `Making ${fileName}`, done: `${fileName} is ready`, failed: `${fileName} was not made` }[step]
  return (
    <dialog
      ref={dialog} className="export" aria-labelledby="export-title"
      onClose={() => {
        if (!dialog.current?.open) onClose() // the event comes late: in development, React has opened it again by then
      }}
      onClick={(e) => {
        if (e.target === dialog.current) onClose() // the backdrop: the content covers the rest
      }}
    >
      <div className="export-content">
        <div className="picker-top">
          <h2 ref={heading} id="export-title" tabIndex={-1}>{title}</h2>
          <button type="button" className="quiet-button" onClick={onClose}>Close</button>
        </div>
        <Progress state={state} />
        {step === 'idle' && <Setup {...props} {...subject} again={again} open={subject.doc === props.doc} />}
        {(step === 'loading' || step === 'making') && <Running state={state} onCancel={() => exporter.cancel()} />}
        {step === 'done' && (
          <>
            <p>Your browser should have saved it already ({fileSize(state.file!.megabytes)}). If not, save it here.</p>
            <div className="export-actions">
              <a className="solid-button" href={state.file!.url} download={fileName}>Save MP3</a>
              <button type="button" className="quiet-button" onClick={() => exporter.reset()}>Make another MP3</button>
            </div>
          </>
        )}
        {step === 'failed' && (
          <>
            <p role="alert" className="picker-problem">{state.problem}</p>
            <div className="export-actions">
              <button type="button" className="solid-button" onClick={() => void exporter.retry()}>Try again</button>
              <button type="button" className="quiet-button" onClick={() => exporter.revise()}>Change options</button>
            </div>
          </>
        )}
      </div>
    </dialog>
  )
}

function Setup({ exporter, listening, voices, doc, pdfName, position, again, open }: Props & { again: ExportRequest | null; open: boolean }) {
  const here = useMemo(() => (position && !isStart(doc, position) ? startFrom(doc, position) : null), [doc, position])
  const [fromHere, setFromHere] = useState(!!again?.from)
  const from = fromHere ? here : null
  const parts = useMemo(() => spokenFrom(doc, from), [doc, from])

  /** For this MP3 only: what is listened to stays as it is. */
  const [voiceId, setVoiceId] = useState(again?.voiceId ?? null)
  const [plan, setPlan] = useState<Plan | null>(null)
  const { natural, rate, slow } = voices
  useEffect(() => {
    let current = true
    void exporter.plan().then((plan) => current && setPlan(plan))
    return () => void (current = false)
  }, [exporter, natural])

  if (!parts.length) return <p>There is nothing to read aloud in this document.</p>
  if (!plan) return <p>Checking this device.</p>

  const { mode } = plan
  const model = modelPlace(plan, natural)
  const voice = KOKORO_VOICES.find((v) => v.id === voiceId) ?? exportVoice(listening.settings)
  const voiceName = voice.label.split(',')[0]
  const deviceVoice = voices.deviceVoices.some((v) => v.id === voices.voiceId)
  const chars = parts.reduce((sum, { text }) => sum + text.length, 0)
  const pauses = parts.reduce((sum, { pause }) => sum + pause, 0)
  const work = exporter.secsFor(chars, mode, slow)
  const size = fileSize(megabytes(chars * SECS_PER_CHAR + pauses))

  return (
    <>
      <fieldset>
        <legend className="visually-hidden">What to save</legend>
        <label className="choice">
          <input type="radio" name="export-from" checked={!from} onChange={() => setFromHere(false)} />
          <span>Whole document</span>
        </label>
        <label className="choice">
          <input type="radio" name="export-from" checked={!!from} disabled={!here} onChange={() => setFromHere(true)} />
          <span>
            From current position
            <span className="export-here">{here ? `Starts at “${firstWords(doc, here)}”` : open && 'Click a word in the document first.'}</span>
          </span>
        </label>
      </fieldset>
      <p>Takes {timeText(work)} to make. The file will be {size}.</p>
      {work > LONG_SECS && <p className="export-warning">This will take more than 10 minutes. Keep this tab open until it is done.</p>}
      <div className="export-notes">
        <label className="export-voice">
          Voice
          <select value={voice.id} onChange={(e) => setVoiceId(e.target.value)}>
            {KOKORO_VOICES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        {deviceVoice && <p>Device voices can't be saved to a file, so the MP3 uses the {voiceName} voice.</p>}
        {rate !== 1 && <p>The MP3 is made at normal speed (1×). Your music or podcast app can play it faster or slower.</p>}
        {model === 'coming' && <p>The natural voices are being downloaded: {megabytesOf(voices.progress, mode)}. The MP3 starts when they are here.</p>}
        {model === 'here' && !plan.voices.includes(voice.id) && <p>The {voiceName} voice has to be downloaded first. That is about {VOICE_MB} MB, one time.</p>}
        {model === 'missing' && <p>The voice has to be downloaded first. That is {MODEL_MB[mode]} MB, one time. Your PDF stays on this device.</p>}
      </div>
      <div className="export-actions">
        <button
          type="button" className="solid-button"
          onClick={() => exporter.start({ doc, pdfName, from, voiceId: voice.id, mode, model })}
        >
          {model === 'missing' ? `Download voice (${MODEL_MB[mode]} MB) and make MP3` : 'Make MP3'}
        </button>
      </div>
    </>
  )
}

const megabytesOf = (fraction: number, mode: Plan['mode']) => `${Math.round(fraction * MODEL_MB[mode])} of ${MODEL_MB[mode]} MB`

function firstWords(doc: DocText, { s, w }: Position): string {
  const words = doc.sentences[s].words.slice(Math.max(0, w)).map((x) => x.spoken).filter(Boolean)
  return words.slice(0, 6).join(' ') + (words.length > 6 ? ' …' : '')
}

function Running({ state, onCancel }: { state: ExportState; onCancel: () => void }) {
  const { step, mode, model, fraction, secsLeft } = state
  const downloading = step === 'loading' && model !== 'here' && fraction < 1
  const known = step === 'making' || downloading
  return (
    <>
      <div className="export-progress">
        <progress aria-label={downloading ? 'Download of the voice' : 'Progress of the MP3'} value={known ? fraction : undefined} max={1} />
        <p>
          <span>{step === 'making' ? `${percent(state)}%` : downloading ? 'Downloading the voice (one time)' : 'Getting the voice ready'}</span>
          <span className="download-size">
            {step === 'making' && `${sentenceCase(timeText(secsLeft))} left`}
            {downloading && megabytesOf(fraction, mode)}
          </span>
        </p>
      </div>
      <p>
        You can close this window and use the page meanwhile. Keep this tab open until the MP3 is done.
        {mode === 'webgpu' && ' Listening goes first, so it can take longer while you listen.'}
      </p>
      <div className="export-actions">
        <button type="button" className="quiet-button" onClick={onCancel}>Cancel</button>
      </div>
    </>
  )
}

const sentenceCase = (text: string) => text[0].toUpperCase() + text.slice(1)
