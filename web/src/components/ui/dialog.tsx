import { type ReactNode } from 'react'
import { useApp } from '@/ThemeProvider'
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
  const { t } = useApp()
  if (!open) return null
  return (
    <div style={{ zIndex }} className="fixed inset-0 flex items-center justify-center bg-black/70" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title ?? t('对话框')} className={cn(`max-h-[90vh] w-[calc(100%_-_2rem)] overflow-y-auto rounded-xl border border-gray-700 bg-gray-900 p-5 text-gray-100 shadow-2xl sm:p-6`, width)} onClick={e => e.stopPropagation()}>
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
