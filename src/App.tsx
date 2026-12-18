import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { isFake } from './fakeMode'
import { Listening } from './player/listening'
import { voiceSources } from './player/sources'
import { useReader } from './player/useReader'
import { Bookmark } from './storage/bookmark'
import { fileKey, loadSettings, saveSettings, type SavedSettings } from './storage/settings'
import { isStart, loadDocText, PdfError, placeOf, textOf, type PdfErrorCode, type Position, type WordRef } from './text'
import { DropZone, useFileDrop } from './ui/DropZone'
import { FileButton } from './ui/FileButton'
import { Notice } from './ui/Notice'
import { PdfView, type PdfViewHandle } from './ui/PdfView'
import { PlayerBar } from './ui/PlayerBar'

const ERROR_COPY: Record<PdfErrorCode, string> = {
  password: 'This PDF is password-protected. Remove the password and try again.',
  corrupt: "Couldn't open this file as a PDF.",
  failed: 'Something went wrong opening this PDF. Please try again.',
}
const NO_TEXT = "This PDF looks like a scanned image, so there's no text to read. Scanned PDFs aren't supported yet."

let settings = loadSettings()

/** Saves only when something changed here, so that a tab that is merely open does not undo what was chosen in another. */
function remember(change: Partial<SavedSettings>) {
  const next = { ...settings, ...change }
  if (JSON.stringify(next) !== JSON.stringify(settings)) saveSettings((settings = next))
}

const { skipHeaders: _, ...voiceSettings } = settings
/** Voice, speed and the natural voices, kept while documents come and go. */
const listening = new Listening(voiceSources(), voiceSettings)
listening.subscribe(() => remember(listening.settings))

/** `text` was made with the `skipHeaders` beside it. */
type Opened = Awaited<ReturnType<typeof loadDocText>> & { id: number; name: string; skipHeaders: boolean; bookmark: Bookmark }

async function load(file: File, signal: AbortSignal) {
  // Files of another known type are turned away before reading what may be gigabytes of video.
  if (file.type && file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) throw new PdfError('corrupt')
  const { skipHeaders } = settings
  const data = await file.arrayBuffer()
  const result = await loadDocText(data, { signal, skipHeaders })
  return { ...result, skipHeaders, bookmark: new Bookmark(fileKey(data)) } // nothing waits for the key
}

export function App() {
  const [opened, setOpened] = useState<Opened | null>(null)
  const [loading, setLoading] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const voices = useSyncExternalStore(listening.subscribe, () => listening.state)
  const [skipHeaders, setSkipHeaders] = useState(settings.skipHeaders)
  const doc = useMemo(() => opened && {
    file: opened,
    text: opened.skipHeaders === skipHeaders ? opened.text : textOf(opened.pages, { skipHeaders }),
  }, [opened, skipHeaders])
  const reader = useReader(doc, listening, voices)
  const { position, play, pause } = reader
  const view = useRef<PdfViewHandle>(null)
  const name = useRef<HTMLHeadingElement>(null)
  const latest = useRef({ id: 0, load: new AbortController() })

  const open = useCallback(async (file: File) => {
    latest.current.load.abort() // a newer file replaces one that is still opening
    const { id, load: { signal } } = (latest.current = { id: latest.current.id + 1, load: new AbortController() })
    pause()
    setPicking(false) // and with it a voice preview
    setLoading(file.name)
    setError(null)
    try {
      const result = await load(file, signal)
      if (signal.aborted) {
        void result.doc.destroy()
        return
      }
      setOpened({ ...result, id, name: file.name })
      setLoading(null)
      if (!result.text.sentences.length) setError(NO_TEXT)
    } catch (e) {
      if (signal.aborted) return
      setLoading(null)
      setError(ERROR_COPY[e instanceof PdfError ? e.code : 'failed'])
    }
  }, [pause])

  useEffect(() => listening.start(), [])

  // Runs after the old pages have cancelled their own work.
  useEffect(() => {
    if (opened) return () => void opened.doc.destroy()
  }, [opened])

  // The start screen took the focus with it. Put it at the top, next to "Open another".
  useEffect(() => {
    if (opened && document.activeElement === document.body) name.current?.focus({ preventScroll: true })
  }, [opened])

  /** Where an earlier visit stopped, until the reader has answered the offer to go on from there. */
  const [found, setFound] = useState<WordRef | null>(null)
  useEffect(() => {
    if (!opened) return
    let current = true
    void opened.bookmark.found.then((ref) => current && setFound(ref))
    return () => {
      current = false
      setFound(null)
    }
  }, [opened])
  const resumeAt = useMemo(() => found && doc && placeOf(doc.text, found), [found, doc])
  // The place is taken once the reader is somewhere, however that came about.
  const offered = resumeAt && !position && reader.state === 'paused' && !isStart(doc!.text, resumeAt)

  useEffect(() => {
    if (!isFake) return
    const words = position && doc?.text.sentences[position.s]?.words
    ;(window as { __reading?: string }).__reading = words ? words.map((w) => w.spoken).filter(Boolean).join(' ') : undefined
  }, [doc, position])

  const start = (from: Position | null) => {
    setFound(null)
    if (!play(from)) setPicking(true)
  }
  const onPlay = (from: Position | null = null) => {
    start(from)
    view.current?.follow()
  }

  const dragging = useFileDrop(open)
  const status = <p role="status" className="status">{loading && `Opening ${loading}`}</p>

  if (!opened || !doc) {
    return (
      <main className="start">
        <div className="start-intro">
          <h1>PDF Narrator</h1>
          <p className="start-lead">Open a PDF and have it read to you, starting from any word you click.</p>
          <p className="start-note">Your PDF stays on this device.</p>
          {status}
          {error && <Notice message={error} />}
        </div>
        <DropZone dragging={dragging} onFile={open} />
      </main>
    )
  }

  return (
    <>
      <header className="top">
        <div className="top-bar">
          <h1 ref={name} tabIndex={-1} className="top-name" title={opened.name}>{opened.name}</h1>
          {status}
          <FileButton className="quiet-button" onFile={open}>Open another</FileButton>
        </div>
        {error && <Notice message={error} onDismiss={() => setError(null)} />}
      </header>
      <main className={dragging ? 'reader reader-dragging' : 'reader'}>
        <PdfView
          key={opened.id} ref={view} doc={doc.text} pdf={opened.doc} pages={opened.pages}
          current={position} onWordClick={start}
        />
      </main>
      {/* Skipping headers can leave nothing to read. The setting must stay in reach then. */}
      {(opened.text.sentences.length > 0 || doc.text.sentences.length > 0) && (
        <PlayerBar
          player={reader.player} state={reader.state} problem={reader.problem} listening={listening} voices={voices}
          picking={picking} onPicking={setPicking} onPlay={() => onPlay()} onPause={pause}
          offer={!offered ? null : {
            page: found!.page,
            onResume: () => onPlay(resumeAt),
            onStartOver: () => {
              opened.bookmark.save(null)
              onPlay({ s: 0, w: -1 })
            },
          }}
          skipHeaders={skipHeaders}
          onSkipHeaders={(skip) => {
            remember({ skipHeaders: skip })
            setSkipHeaders(skip)
          }}
        />
      )}
    </>
  )
}
