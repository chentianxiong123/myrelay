import { useState, useEffect } from 'react'
import { CheckCircle, XCircle, AlertTriangle, Info, X } from 'lucide-react'

export type ToastType = 'success' | 'error' | 'warning' | 'info'
export interface Toast {
  id: number
  type: ToastType
  message: string
  duration?: number
}

let toastId = 0
const listeners: ((toasts: Toast[]) => void)[] = []
let toasts: Toast[] = []

export function toast(type: ToastType, message: string, duration = 4000) {
  const id = ++toastId
  toasts = [...toasts, { id, type, message, duration }]
  listeners.forEach(l => l(toasts))
  setTimeout(() => {
    toasts = toasts.filter(t => t.id !== id)
    listeners.forEach(l => l(toasts))
  }, duration)
}

export function ToastContainer() {
  const [items, setItems] = useState<Toast[]>([])
  
  useEffect(() => {
    const listener = (newToasts: Toast[]) => setItems([...newToasts])
    listeners.push(listener)
    return () => {
      const idx = listeners.indexOf(listener)
      if (idx > -1) listeners.splice(idx, 1)
    }
  }, [])

  const remove = (id: number) => {
    toasts = toasts.filter(t => t.id !== id)
    listeners.forEach(l => l(toasts))
  }

  const icons = {
    success: <CheckCircle className="w-4 h-4 text-emerald-400" />,
    error: <XCircle className="w-4 h-4 text-red-400" />,
    warning: <AlertTriangle className="w-4 h-4 text-amber-400" />,
    info: <Info className="w-4 h-4 text-blue-400" />,
  }

  const colors = {
    success: 'border-emerald-900/60 bg-emerald-950/90',
    error: 'border-red-900/60 bg-red-950/90',
    warning: 'border-amber-900/60 bg-amber-950/90',
    info: 'border-blue-900/60 bg-blue-950/90',
  }

  return (
    <div className="fixed top-4 right-4 z-[100] space-y-2 pointer-events-none">
      {items.map(t => (
        <div
          key={t.id}
          className={`pointer-events-auto flex items-start gap-2 rounded border p-3 shadow-lg backdrop-blur-sm ${colors[t.type]}`}
          style={{ animation: 'slideIn 0.2s ease-out' }}
        >
          {icons[t.type]}
          <span className="text-sm text-gray-200 flex-1">{t.message}</span>
          <button onClick={() => remove(t.id)} className="text-gray-500 hover:text-gray-300">
            <X className="w-3 h-3" />
          </button>
        </div>
      ))}
    </div>
  )
}
