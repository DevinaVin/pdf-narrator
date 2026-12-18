export function Notice({ message, onDismiss }: { message: string; onDismiss?: () => void }) {
  return (
    <div className="notice">
      <p role="alert">{message}</p>
      {onDismiss && <button type="button" className="quiet-button" onClick={onDismiss}>Dismiss</button>}
    </div>
  )
}
