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
    : "The natural voices couldn't start on this device."
}
