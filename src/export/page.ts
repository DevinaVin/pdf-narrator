// What an export needs from the browser page around it.

/** Has the browser ask before the page is left, until `over`. */
export function guardPage(over: AbortSignal) {
  const ask = (e: BeforeUnloadEvent) => {
    e.preventDefault()
    e.returnValue = 'leave?' // for Chromium before 119. The text is never shown.
  }
  window.addEventListener('beforeunload', ask, { signal: over })
}

/** Keeps the screen on until `over`, where the browser allows it. It lets go by itself whenever the tab is hidden. */
export function keepAwake(over: AbortSignal) {
  let lock: WakeLockSentinel | undefined
  const request = async () => {
    if (document.visibilityState !== 'visible') return
    try {
      lock = await navigator.wakeLock.request('screen')
      if (over.aborted) await lock.release()
    } catch {
      // Not supported, or refused to save battery. The export goes on without it.
    }
  }
  document.addEventListener('visibilitychange', request, { signal: over })
  over.addEventListener('abort', () => void lock?.release().catch(() => {}))
  void request()
}

/** Starts a download. Browsers may ignore it when the last click was long ago. */
export function saveFile(url: string, name: string) {
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
}
