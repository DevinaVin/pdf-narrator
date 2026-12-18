/** What every engine rejects with when the caller stops it, whatever reason the signal carries. */
export const abortError = () => new DOMException('Stopped', 'AbortError')
