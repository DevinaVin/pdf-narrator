/** What every engine rejects with when the caller stops it, whatever reason the signal carries. */
export const abortError = () => new DOMException('Stopped', 'AbortError')

/** Waits for something that cannot be stopped itself, until `signal` is aborted. */
export function unlessAborted<T>(wait: Promise<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) return reject(abortError())
    const stop = () => reject(abortError())
    signal.addEventListener('abort', stop, { once: true })
    void wait.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}
