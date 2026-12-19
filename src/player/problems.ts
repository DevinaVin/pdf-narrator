import { ModelGoneError } from '../tts/kokoroEngine'

/** Something could not be downloaded, such as the file of a voice. */
export const isNetwork = (e: Error) => /fetch|network|load failed|downloaded/i.test(e.message)

/** What to tell the reader when a sentence could not be spoken. */
export function voiceProblem(
  e: Error,
  online = navigator.onLine,
  otherwise = 'The voice stopped working, so reading is paused at this sentence.',
): string {
  if (!isNetwork(e)) return otherwise
  return online
    ? "This voice couldn't be reached. Check your connection, or choose another voice."
    : "You're offline, and this voice needs the internet. Reconnect, or choose another voice."
}

/** What to tell the reader when the natural voices could not be had. */
export function downloadProblem(e: Error): string {
  return isNetwork(e)
    ? "The download didn't finish. Check your connection, then try again."
    : "The natural voices couldn't start on this device. Reloading the page may help."
}

/** What to tell the reader when an MP3 could not be made. */
export function exportProblem(e: Error, during: 'loading' | 'making'): string {
  if (e instanceof ModelGoneError) return 'The voice stopped, and it has to be downloaded again.'
  const what = `${e.name} ${e.message}`
  if (/quota|storage/i.test(what)) return 'There is not enough free storage for this. Make some room, then try again.'
  if (/RangeError|memory|allocation/i.test(what)) return 'This device ran out of memory. Close other tabs, then try again, or make the MP3 on a computer.'
  if (e.name === 'AbortError') return 'The download of the natural voices was stopped.'
  // Also after an update of the site, which takes away the files that a page opened before it would ask for.
  if (/module script|imported module/i.test(what)) return "A part of this page couldn't be loaded. Check your connection, then reload the page."
  if (during === 'loading') return downloadProblem(e)
  return isNetwork(e)
    ? "This voice couldn't be reached. Check your connection, then try again."
    : "A sentence couldn't be spoken, so the MP3 wasn't finished."
}
