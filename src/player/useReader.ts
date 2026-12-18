import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isFake } from '../fakeMode'
import type { DocText, Position } from '../text'
import type { Listening, ListeningState } from './listening'
import { Player, type PlayerState } from './Player'
import { voiceProblem } from './problems'

interface Doc { text: DocText; name: string }

/** Connects a Player to React: one for each open document, following the chosen voice and speed. */
export function useReader(doc: Doc | null, listening: Listening, voices: ListeningState) {
  const { voiceId, rate } = voices
  /** A voice may turn up any moment without the reader doing anything. */
  const searching = voiceId === null && (voices.searching || voices.natural === 'checking' || voices.natural === 'starting')
  const [player, setPlayer] = useState<Player | null>(null)
  const [state, setState] = useState<PlayerState>('paused')
  const [at, setAt] = useState<{ doc: Doc; position: Position } | null>(null)
  const position = at && at.doc === doc ? at.position : null // never a place in the document before
  const [problem, setProblem] = useState<string | null>(null)
  const latest = useRef({ doc, voiceId, rate, player, position, searching })
  /** Where to start as soon as there is a voice: set when play is pressed while voices are still being found or loaded. */
  const waiting = useRef<{ doc: Doc; from: Position | null } | null>(null)
  useLayoutEffect(() => {
    latest.current = { doc, voiceId, rate, player, position, searching }
  })

  const readable = !!doc?.text.sentences.length && voiceId !== null
  useEffect(() => {
    if (!doc || !readable) return
    const { voiceId, rate, position } = latest.current
    const next = new Player(doc.text, listening.engineOf(voiceId!), {
      voiceId: voiceId!, rate, title: doc.name, start: position ?? undefined,
    })
    const on = <T,>(type: string, fn: (detail: T) => void) => next.addEventListener(type, (e) => fn((e as CustomEvent<T>).detail))
    on<Position>('position', (position) => setAt({ doc, position }))
    on<PlayerState>('state', (s) => {
      setState(s)
      if (s !== 'paused') setProblem(null)
    })
    on<Error>('error', (e) => {
      console.error(e)
      setProblem(voiceProblem(e))
    })
    if (isFake) on('clipstart', (clip) => ((window as { __spoken?: unknown[] }).__spoken ??= []).push(clip))
    setPlayer(next)
    const asked = waiting.current?.doc === doc ? waiting.current : null
    waiting.current = null
    if (asked) setState('paused') // what the player really is, until it says otherwise
    if (asked?.from) next.playFrom(asked.from)
    else if (asked) next.resume()
    const leave = () => next.pause() // some browsers go on speaking after the page is gone
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      next.destroy()
      setPlayer(null)
      setState('paused')
      setProblem(null)
    }
  }, [doc, readable, listening])

  useEffect(() => {
    if (voiceId !== null) player?.setVoice(voiceId, listening.engineOf(voiceId))
  }, [player, voiceId, listening])
  useEffect(() => player?.setRate(rate), [player, rate])

  useEffect(() => {
    if (searching || voiceId !== null || !waiting.current) return
    waiting.current = null
    setState('paused')
  }, [searching, voiceId])

  /** Reads from a word, or goes on where it was. Returns false when there is no voice to read with. */
  const play = useCallback((from: Position | null) => {
    const { doc, player, position, searching } = latest.current
    if (player) {
      if (from) player.playFrom(from)
      else player.resume()
      return true
    }
    if (from && doc) setAt({ doc, position: from })
    if (searching && doc) {
      waiting.current = { doc, from: from ?? position }
      setState('loading')
    }
    return searching
  }, [])
  const pause = useCallback(() => {
    latest.current.player?.pause()
    if (!waiting.current) return
    waiting.current = null
    setState('paused')
  }, [])

  return { player, state, position, problem, play, pause }
}
