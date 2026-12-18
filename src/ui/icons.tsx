import type { ReactNode } from 'react'

// Drawn on a 24-unit grid. The buttons around them carry the names.
const Icon = ({ size = 24, children }: { size?: number; children: ReactNode }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden="true" focusable="false">{children}</svg>
)

export const PlayIcon = ({ size }: { size?: number }) => <Icon size={size}><path d="M7 4.2v15.6a.8.8 0 0 0 1.2.7l12.4-7.8a.8.8 0 0 0 0-1.4L8.2 3.5a.8.8 0 0 0-1.2.7Z" /></Icon>
export const PauseIcon = ({ size }: { size?: number }) => <Icon size={size}><path d="M6 4h4v16H6zM14 4h4v16h-4z" /></Icon>
export const StopIcon = ({ size }: { size?: number }) => <Icon size={size}><path d="M6 6h12v12H6z" /></Icon>
export const PreviousIcon = () => <Icon><path d="M5 5h2.2v14H5zM19 5.6v12.8a.6.6 0 0 1-.9.5L8.6 12.5a.6.6 0 0 1 0-1l9.5-6.4a.6.6 0 0 1 .9.5Z" /></Icon>
export const NextIcon = () => <Icon><path d="M16.8 5H19v14h-2.2zM5 5.6v12.8a.6.6 0 0 0 .9.5l9.5-6.4a.6.6 0 0 0 0-1L5.9 5.1a.6.6 0 0 0-.9.5Z" /></Icon>

/** An arrow going round the number 10, one way or the other. */
export const TenIcon = ({ forward = false }: { forward?: boolean }) => (
  <Icon size={34}>
    <g transform={forward ? 'matrix(-1 0 0 1 24 0)' : undefined}>
      <path d="M12 3.5a9 9 0 1 1-8.6 6.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M13 .4v6.2L8.4 3.5z" />
    </g>
    <text x="12" y="15.9" textAnchor="middle" fontSize="9.5" fontWeight="700">10</text>
  </Icon>
)
/** Two sliders. */
export const SettingsIcon = () => <Icon size={20}><path d="M4 8h8m6 0h2M4 16h2m6 0h8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /><g fill="none" stroke="currentColor" strokeWidth="2"><circle cx="15" cy="8" r="2.6" /><circle cx="9" cy="16" r="2.6" /></g></Icon>
