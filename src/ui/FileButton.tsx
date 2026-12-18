import { useRef, type ReactNode } from 'react'

/** A button that opens the system file picker. */
export function FileButton({ className, children, onFile }: { className: string; children: ReactNode; onFile: (file: File) => void }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <button type="button" className={className} onClick={() => input.current!.click()}>{children}</button>
      <input
        ref={input}
        type="file"
        accept="application/pdf,.pdf"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = '' // so that choosing the same file again still counts as a change
          if (file) onFile(file)
        }}
      />
    </>
  )
}
