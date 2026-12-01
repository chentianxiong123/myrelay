import { type ReactNode } from 'react'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'

interface DialogProps {
  open: boolean
  onClose: () => void
  title?: string
  /** 弹窗宽度，默认 max-w-lg */
  width?: string
  /** 层级，默认 50；嵌套弹窗传更高值 */
  zIndex?: number
  children: ReactNode
}

export function Dialog({ open, onClose, title, width = 'max-w-lg', zIndex = 50, children }: DialogProps) {
  if (!open) return null
  return (
    <div style={{ zIndex }} className="fixed inset-0 flex items-center justify-center bg-black/70" onClick={onClose}>
      <div className={cn(`w-full ${width} rounded-xl bg-gray-900 border border-gray-700 text-gray-100 p-6 shadow-2xl`)} onClick={e => e.stopPropagation()}>
        {title && (
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-lg font-semibold">{title}</h2>
            <button onClick={onClose} className="rounded p-1 text-gray-500 hover:text-gray-200 hover:bg-gray-800"><X className="h-4 w-4" /></button>
          </div>
        )}
        {children}
      </div>
    </div>
  )
}
