import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Exporter } from './export/Exporter'
import { isFake } from './fakeMode'
import { Listening } from './player/listening'
import { voiceSources } from './player/sources'
import { useReader } from './player/useReader'
import { Bookmark } from './storage/bookmark'
import { fileKey, loadSettings, saveSettings } from './storage/settings'
import { looksScanned } from './scan/scanText'
import { isStart, loadDocText, PdfError, placeOf, refOf, textOf, type PdfErrorCode, type Position, type RawPage, type WordRef } from './text'
import { DropZone, useFileDrop } from './ui/DropZone'
import { Mp3Export } from './ui/ExportDialog'
import { FileButton } from './ui/FileButton'
import { Notice } from './ui/Notice'
import { PdfView, type PdfViewHandle } from './ui/PdfView'
import { PlayerBar } from './ui/PlayerBar'

const ERROR_COPY: Record<PdfErrorCode, string> = {
  password: 'This PDF is password-protected. Remove the password and try again.',
  corrupt: "Couldn't open this file as a PDF.",
  failed: 'Something went wrong opening this PDF. Please try again.',
}
const NO_TEXT = 'There is no text to read in this PDF. Handwriting and unclear scans often can\'t be recognised.'
const SCAN_FAILED = "The text in the scanned pages couldn't be recognised. Check your connection, then open the PDF again."
/** Milliseconds between additions of recognised pages to the text, which takes a moment in a long book. */
const ADD_EVERY = 1500

const { skipHeaders: savedSkipHeaders, ...voiceSettings } = loadSettings()
/** Voice, speed and the natural voices, kept while documents come and go. */
const sources = voiceSources()
const listening = new Listening(sources, voiceSettings, saveSettings)
const exporter = new Exporter(listening, sources)

/** `text` was made with the `skipHeaders` beside it. */
type Opened = Awaited<ReturnType<typeof loadDocText>> & { id: number; name: string; skipHeaders: boolean; bookmark: Bookmark }

async function load(file: File, skipHeaders: boolean, signal: AbortSignal) {
  // Files of another known type are turned away before reading what may be gigabytes of video.
  if (file.type && file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) throw new PdfError('corrupt')
  const data = await file.arrayBuffer()
  const { doc, pages: found } = await loadDocText(data, { signal, skipHeaders })
  const pages = found.map((page) => (looksScanned(page) ? { ...page, pending: true } : page))
  return { doc, pages, text: textOf(pages, { skipHeaders }), skipHeaders, bookmark: new Bookmark(fileKey(data)) } // nothing waits for the key
}

export function App() {
  const [opened, setOpened] = useState<Opened | null>(null)
  const [loading, setLoading] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const voices = useSyncExternalStore(listening.subscribe, () => listening.state)
  const [skipHeaders, setSkipHeaders] = useState(savedSkipHeaders)
  /** The pages as far as they are recognised, if there are scanned ones. */
  const [scanned, setScanned] = useState<{ file: Opened; pages: RawPage[]; failed?: boolean } | null>(null)
  const pages = scanned && scanned.file === opened ? scanned.pages : opened?.pages
  const doc = useMemo(() => !opened || !pages ? null : {
    file: opened,
    text: opened.skipHeaders === skipHeaders && opened.pages === pages ? opened.text : textOf(pages, { skipHeaders }),
    reading: `${opened.id} ${skipHeaders}`,
  }, [opened, pages, skipHeaders])
  const toScan = useMemo(() => opened?.pages.filter((p) => p.pending).length ?? 0, [opened])
  const unscanned = pages?.filter((p) => p.pending).length ?? 0
  const reader = useReader(doc, listening, voices)
  const { position, play, pause } = reader
  const view = useRef<PdfViewHandle>(null)
  const name = useRef<HTMLHeadingElement>(null)
  const latest = useRef({ id: 0, load: new AbortController() })
  const latestSkipHeaders = useRef(skipHeaders)

  const open = useCallback(async (file: File) => {
    latest.current.load.abort() // a newer file replaces one that is still opening
    const { id, load: { signal } } = (latest.current = { id: latest.current.id + 1, load: new AbortController() })
    pause()
    setPicking(false) // and with it a voice preview
    setLoading(file.name)
    setError(null)
    try {
      const result = await load(file, latestSkipHeaders.current, signal)
      if (signal.aborted) {
        void result.doc.destroy()
        return
      }
      setOpened({ ...result, id, name: file.name })
      setLoading(null)
    } catch (e) {
      if (signal.aborted) return
      setLoading(null)
      setError(ERROR_COPY[e instanceof PdfError ? e.code : 'failed'])
    }
  }, [pause])

  useEffect(() => listening.start(), [])

  const readingPage = useRef<number | null>(null)
  useEffect(() => {
    if (!opened?.pages.some((p) => p.pending)) return
    const stop = new AbortController()
    const { signal } = stop
    let pages = opened.pages
    let added = -Infinity
    let timer: ReturnType<typeof setTimeout> | undefined
    let resume: number | null = null
    void opened.bookmark.found.then((ref) => (resume = ref?.page ?? null))
    const add = (failed = false) => {
      clearTimeout(timer)
      timer = undefined
      added = performance.now()
      if (failed) pages = pages.map((p) => (p.pending ? { ...p, pending: false } : p)) // nothing is waited for any more
      if (!signal.aborted) setScanned({ file: opened, pages, failed })
    }
    void import('./scan/scan').then(({ scanPages }) => scanPages(opened.doc, opened.pages, {
      signal,
      first: () => [readingPage.current, view.current?.pageInView(), resume].filter((p) => p != null),
      onPage: (page) => {
        pages = pages.map((p) => (p.index === page.index ? page : p))
        timer ??= setTimeout(add, added + ADD_EVERY - performance.now())
      },
    })).then(() => add(), (e) => {
      if (signal.aborted) return
      console.error(e)
      setError(SCAN_FAILED)
      add(true)
    })
    return () => {
      stop.abort()
      clearTimeout(timer)
    }
  }, [opened])

  const nothing = !!doc && !unscanned && !scanned?.failed && !doc.text.sentences.length
  useEffect(() => {
    if (opened && nothing && opened.skipHeaders === latestSkipHeaders.current) setError(NO_TEXT)
  }, [opened, nothing])

  // Runs after the old pages have cancelled their own work.
  useEffect(() => {
    if (opened) return () => void opened.doc.destroy()
  }, [opened])

  // The start screen took the focus with it. Put it at the top, next to "Open another".
  useEffect(() => {
    if (opened && document.activeElement === document.body) name.current?.focus({ preventScroll: true })
  }, [opened])

  /** Where an earlier visit stopped. */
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
  /** The document for which the reader has answered the offer to go on from there, or has started reading without it. */
  const [answered, setAnswered] = useState<Opened | null>(null)
  useEffect(() => {
    readingPage.current = position && doc ? refOf(doc.text, position).page : null
  }, [position, doc])
  const active = reader.state === 'playing' || reader.state === 'loading'
  useEffect(() => {
    if (active) setAnswered(opened) // the system's media controls can start it too
  }, [active, opened])
  const offered = resumeAt && answered !== opened && !active && !isStart(doc!.text, resumeAt)

  useEffect(() => {
    if (!isFake) return
    const words = position && doc?.text.sentences[position.s]?.words
    ;(window as { __reading?: string }).__reading = words ? words.map((w) => w.spoken).filter(Boolean).join(' ') : undefined
  }, [doc, position])

  const start = (from: Position | null) => {
    setAnswered(opened)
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
        <footer className="start-credit">
          Made by DevinaVin. <a href="https://github.com/DevinaVin/pdf-narrator">Source code and license</a>
        </footer>
      </main>
    )
  }

  return (
    <>
      <header className="top">
        <div className="top-bar">
          <h1 ref={name} tabIndex={-1} className="top-name" title={opened.name}>{opened.name}</h1>
          {status}
          <Mp3Export exporter={exporter} listening={listening} voices={voices} doc={doc.text} pdfName={opened.name} position={position} unfinished={unscanned > 0} />
          <FileButton className="quiet-button" onFile={open}>Open<span className="wide-only"> another</span></FileButton>
        </div>
        {unscanned > 0 && (
          <div className="scanning">
            <p>
              Recognising the text in scanned pages: {toScan - unscanned} of {toScan}.
              {doc.text.sentences.length > 0 && ' You can listen to the pages that are done.'}
            </p>
            <progress max={toScan} value={toScan - unscanned} aria-label="Scanned pages recognised" />
          </div>
        )}
        {error && <Notice message={error} onDismiss={() => setError(null)} />}
      </header>
      <main className={dragging ? 'reader reader-dragging' : 'reader'}>
        <PdfView
          key={opened.id} ref={view} doc={doc.text} pdf={opened.doc} pages={pages!}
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
            saveSettings({ skipHeaders: skip })
            latestSkipHeaders.current = skip
            setSkipHeaders(skip)
          }}
        />
      )}
    </>
  )
}
