import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { isFake } from '../fakeMode'
import type { Bookmark } from '../storage/bookmark'
import { isStart, movePlace, refOf, type DocText, type Position } from '../text'
import type { Listening, ListeningState } from './listening'
import { Player, type PlayerState } from './Player'
import { voiceProblem } from './problems'

interface OpenFile { name: string; bookmark: Bookmark }
/**
 * An open file and what is read of it. When only the text changes, reading keeps its place.
 * With the same `reading`, text was only added: then it doesn't even stop.
 */
interface Doc { file: OpenFile; text: DocText; reading: unknown }

/** Connects a Player to React: one for each open document, following the chosen voice and speed. */
export function useReader(doc: Doc | null, listening: Listening, voices: ListeningState) {
  const { voiceId, rate } = voices
  /** A voice may turn up any moment without the reader doing anything. */
  const searching = voiceId === null && (voices.searching || voices.natural === 'checking' || voices.natural === 'starting')
  const [player, setPlayer] = useState<Player | null>(null)
  /** Belongs to one file: another that takes its place has not been played yet. */
  const [status, setStatus] = useState<{ file: OpenFile; state: PlayerState } | null>(null)
  const state = status && status.file === doc?.file ? status.state : 'paused'
  const [at, setAt] = useState<{ doc: Doc; position: Position } | null>(null)
  const position = useMemo(() => {
    if (!doc || at?.doc.file !== doc.file) return null // never a place in the document before
    return at.doc.text === doc.text ? at.position : movePlace(at.doc.text, at.position, doc.text)
  }, [at, doc])
  /** Nothing is left to read from the place on, now that the text has changed. */
  const pastEnd = !!at && at.doc.file === doc?.file && !position
  const [problem, setProblem] = useState<string | null>(null)
  const latest = useRef({ doc, voiceId, rate, player, position, pastEnd, searching })
  /** What to read as soon as there is a player: set when play is pressed while voices are still being found or loaded. */
  const waiting = useRef<OpenFile | null>(null)
  useLayoutEffect(() => {
    latest.current = { doc, voiceId, rate, player, position, pastEnd, searching }
  })

  /** The document as the player knows it. */
  const known = useRef<Doc | null>(null)
  const moved = useRef<((p: Position | null) => void) | null>(null)
  const reading = doc?.reading
  const readable = !!doc?.text.sentences.length && voiceId !== null
  useEffect(() => {
    const { doc } = latest.current
    if (doc && !doc.text.sentences.length) { // not a wait for a voice: no sound later without being asked again
      waiting.current = null
      setStatus(null)
    }
    if (!doc || !readable) return
    const { voiceId, rate, position, pastEnd } = latest.current
    const next = new Player(doc.text, listening.engineOf(voiceId!), {
      voiceId: voiceId!, rate, title: doc.file.name, start: position ?? undefined,
    })
    const on = <T,>(type: string, fn: (detail: T) => void) => next.addEventListener(type, (e) => fn((e as CustomEvent<T>).detail))
    const { bookmark } = doc.file
    known.current = doc
    let place: Position | null = null
    let now: PlayerState = 'paused'
    moved.current = (p) => (place &&= p)
    const isActive = () => now === 'playing' || now === 'loading'
    const remember = () => {
      const { text } = known.current!
      if (place && now === 'playing') bookmark.save(isStart(text, place) ? null : refOf(text, place))
    }
    on<Position>('position', (position) => {
      setAt({ doc: known.current!, position })
      place = position
      remember()
    })
    on<PlayerState>('state', (s) => {
      if (s === 'ended' && isActive()) bookmark.save(null)
      now = s
      remember()
      setStatus({ file: doc.file, state: s })
      if (s !== 'paused') setProblem(null)
    })
    on<Error>('error', (e) => {
      console.error(e)
      setProblem(voiceProblem(e))
    })
    if (isFake) on('clipstart', (clip) => ((window as { __spoken?: unknown[] }).__spoken ??= []).push(clip))
    setPlayer(next)
    const asked = waiting.current === doc.file
    waiting.current = null
    if (asked) setStatus(null) // what the player really is, until it says otherwise
    if (asked && pastEnd) {
      bookmark.save(null)
      setAt({ doc, position: { s: doc.text.sentences.length - 1, w: -1 } })
      next.finish()
    } else if (asked && position) next.playFrom(position)
    else if (asked) next.resume()
    const leave = () => next.pause() // some browsers go on speaking after the page is gone
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      const { current } = latest
      if (current.doc?.reading !== doc.reading && current.doc?.file === doc.file) { // the same file with another text
        if (isActive()) waiting.current = doc.file
        if (now === 'ended') setAt((current.position = null)) // playing then starts at the beginning, as before
      }
      next.destroy()
      setPlayer(null)
      setStatus(null)
      setProblem(null)
    }
  }, [reading, readable, listening])

  const text = doc?.text
  useEffect(() => {
    const { doc, position } = latest.current
    if (!player || !doc || known.current?.file !== doc.file || known.current.text === doc.text) return
    known.current = doc
    moved.current?.(position)
    player.setDoc(doc.text)
  }, [player, text])

  useEffect(() => {
    if (voiceId !== null) player?.setVoice(voiceId, listening.engineOf(voiceId))
  }, [player, voiceId, listening])
  useEffect(() => player?.setRate(rate), [player, rate])

  useEffect(() => {
    if (searching || voiceId !== null || !waiting.current) return
    waiting.current = null
    setStatus(null)
  }, [searching, voiceId])

  /** Reads from a word, or goes on where it was. Returns false when there is no voice to read with, or nothing to read. */
  const play = useCallback((from: Position | null) => {
    const { doc, player, pastEnd, searching } = latest.current
    if (player) {
      if (from) player.playFrom(from)
      else player.resume()
      return true
    }
    if (from && doc) setAt({ doc, position: from })
    if (!searching || !doc?.text.sentences.length) return false
    if (!from && pastEnd) setAt(null) // like play after the end
    waiting.current = doc.file
    setStatus({ file: doc.file, state: 'loading' })
    return true
  }, [])
  const pause = useCallback(() => {
    latest.current.player?.pause()
    if (!waiting.current) return
    waiting.current = null
    setStatus(null)
  }, [])

  return { player, state, position, problem, play, pause }
}
