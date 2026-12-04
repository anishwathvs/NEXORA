import { useEffect, useId, useRef, type ReactNode } from 'react'
import { Icon } from './Icon'

/** Modal dialog on the native <dialog> element (focus trap, Esc, backdrop). */
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  width = 'max-w-lg',
}: {
  open: boolean
  onClose: () => void
  title: ReactNode
  description?: ReactNode
  children: ReactNode
  footer?: ReactNode
  width?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (open && !el.open) el.showModal()
    if (!open && el.open) el.close()
  }, [open])

  return (
    <dialog
      ref={ref}
      aria-labelledby={`${id}-title`}
      aria-describedby={description ? `${id}-description` : undefined}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose()
      }}
      className={`m-auto w-[calc(100%-2rem)] ${width} rounded-card border border-line bg-surface p-0 text-ink-body shadow-overlay backdrop:bg-navy/40 backdrop:backdrop-blur-[2px]`}
    >
      {open ? (
        <div className="flex max-h-[85dvh] flex-col">
          <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
            <div>
              <h2 id={`${id}-title`} className="text-base font-semibold text-ink">{title}</h2>
              {description ? <p id={`${id}-description`} className="mt-0.5 text-[13px] text-ink-muted">{description}</p> : null}
            </div>
            <button type="button" onClick={onClose} className="rounded-md p-1 text-ink-muted hover:bg-surface-muted hover:text-ink" aria-label="Close">
              <Icon name="close" size={18} />
            </button>
          </div>
          <div className="overflow-y-auto px-5 py-4">{children}</div>
          {footer ? <div className="flex justify-end gap-2 border-t border-line bg-surface-muted px-5 py-3">{footer}</div> : null}
        </div>
      ) : null}
    </dialog>
  )
}
