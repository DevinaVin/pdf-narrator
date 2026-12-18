import { useEffect, useRef, useState } from 'react'
import { FileButton } from './FileButton'

/** The sheet on the start screen. Dropping is handled for the whole window by `useFileDrop`. */
export function DropZone({ dragging, onFile }: { dragging: boolean; onFile: (file: File) => void }) {
  return (
    <FileButton className={dragging ? 'sheet sheet-dragging' : 'sheet'} onFile={onFile}>
      <span className="sheet-text">
        <mark>{dragging ? 'Let go to open' : 'Choose a PDF'}</mark>
        {dragging ? ' this file.' : <span className="sheet-drop"> or drop one here.</span>}
      </span>
    </FileButton>
  )
}

const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files')

/** Accepts a file dropped anywhere, so a near miss never makes the browser leave the app. Returns true while a file is held over the window. */
export function useFileDrop(onFile: (file: File) => void): boolean {
  const [dragging, setDragging] = useState(false)
  const latest = useRef(onFile)
  useEffect(() => {
    latest.current = onFile
  })
  useEffect(() => {
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      setDragging(true)
    }
    const leave = (e: DragEvent) => {
      if (!e.relatedTarget) setDragging(false) // left the window, not just an element
    }
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      setDragging(false)
      const file = e.dataTransfer?.files[0]
      if (file) latest.current(file)
    }
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [])
  return dragging
}
