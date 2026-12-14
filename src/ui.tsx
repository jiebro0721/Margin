import { useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { X, type LucideIcon } from 'lucide-react'

export function IconButton({icon: Icon, label, size = 17, children, className = '', ...props}: {
  icon: LucideIcon; label: string; size?: number
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className={`icon-btn ${className}`} title={label} aria-label={label} {...props}>
    <Icon size={size}/>{children}</button>
}

export function Dialog({title, tools, children, close, wide}: {title: string; tools?: ReactNode; children: ReactNode; close: () => void; wide?: boolean}) {
  const ref = useRef<HTMLDialogElement>(null), heading = useId()
  useEffect(() => {
    const modal = ref.current!
    modal.showModal()
    modal.querySelector<HTMLElement>('[data-autofocus]')?.focus()
    return () => modal.close()
  }, [])
  return <dialog ref={ref} className={`modal${wide ? ' wide' : ''}`} onCancel={event=>{event.preventDefault();close()}} aria-labelledby={heading}
    onClick={e => {if (e.target === e.currentTarget) close()}}>
    <div className="modal-inner"><div className="dialog-header"><h2 id={heading}>{title}</h2>{tools}<IconButton icon={X} label="关闭对话框" onClick={close}/></div>
      {children}
    </div>
  </dialog>
}

export function MenuItem({icon: Icon, children, shortcut, ...props}: {icon: LucideIcon; shortcut?: string} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button className="menu-item" {...props}><Icon size={16}/><span>{children}</span>{shortcut && <kbd>{shortcut}</kbd>}</button>
}
