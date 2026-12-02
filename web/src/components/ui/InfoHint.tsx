import { Info } from 'lucide-react'

/**
 * 悬浮说明：默认只显示一个 info 图标，鼠标悬浮 / 键盘聚焦才展开解释。
 * 用来把长篇说明从界面上挪走，减少视觉噪音，但不丢信息。
 */
export default function InfoHint({ text, label }: { text: string; label?: string }) {
  return (
    <span className="relative inline-flex group" tabIndex={0} aria-label={label ?? text}>
      <Info className="h-3.5 w-3.5 cursor-help text-gray-500 transition-colors group-hover:text-gray-300 group-focus-within:text-gray-300" />
      <span
        role="tooltip"
        className="pointer-events-none absolute left-1/2 top-5 z-30 w-max max-w-[16rem] -translate-x-1/2 scale-95 rounded-md border border-gray-700 bg-gray-950/95 px-2 py-1.5 text-xs leading-relaxed text-gray-200 opacity-0 shadow-lg transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100"
      >
        {text}
      </span>
    </span>
  )
}