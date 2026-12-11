// ============ 未读角标（3.9.1）============
//
// 一个组件、三种形态（数字 / `99+` / 纯圆点），供项目中心按钮、侧栏页签、
// 「我的」子标签共用。做成一枚组件而不是各处手写 `<span>`，是为了让
// a11y 文案与「0 就不渲染」这两条只有一处实现 —— 否则总有一处会漏：
// 要么读出「有 0 篇新投稿」，要么留一个空的红点占位。
import { badgeText } from '@/lib/community/updates'

interface Props {
  /** 数字角标的值（0 / 负数不渲染）。与 `dot` 同时给时以 `dot` 为准 */
  count?: number
  /** 纯圆点：侧栏页签用（只要"有未读"这个事实，不要数字） */
  dot?: boolean
  /** 覆盖读屏文案（「我的」处是互动数，不是投稿数） */
  label?: string
  /** 断网/降级时保留数字但变灰：不弹错，也不假装一切正常 */
  dim?: boolean
  className?: string
}

export default function NavBadge({ count = 0, dot = false, label, dim = false, className = '' }: Props) {
  const text = dot ? '' : badgeText(count)
  if (!dot && !text) return null
  const aria = label || (dot ? '有未读内容' : `有 ${Math.max(0, Math.floor(count))} 篇新投稿`)
  if (dot) {
    return (
      <span
        role="img"
        aria-label={aria}
        data-nav-badge="dot"
        className={`ml-1 inline-block h-1.5 w-1.5 shrink-0 rounded-full ${dim ? 'bg-ink-500' : 'bg-amber'} motion-safe:animate-pulse ${className}`}
      />
    )
  }
  return (
    <span
      role="img"
      aria-label={aria}
      data-nav-badge="count"
      className={`ml-1 inline-flex h-[1.05rem] min-w-[1.15rem] shrink-0 items-center justify-center rounded-full px-1 text-10 font-semibold leading-none tabular-nums ${dim ? 'bg-ink-600 text-ink-200' : 'bg-amber text-ink-900'} ${className}`}
    >
      {text}
    </span>
  )
}
