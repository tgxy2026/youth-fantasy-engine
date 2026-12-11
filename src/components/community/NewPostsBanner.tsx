// ============ 广场顶部「有新投稿」提示条（3.9.1）============
//
// 🔴 **只提示，不插入**：3.9.1 的设计里刻意**不做**「静默 prepend 新帖」。
//    `FeedPanel` 同一个组件里既有列表又有详情与评论输入框，重排/重挂会打断
//    正在写的评论（用户打了三行字，帖子列表一跳、输入框被卸载 = 白打）。
//    所以新稿只在这里出一行提示，点一下才 `feedKey+1` 重读。
// 🔴 不做动画：`prefers-reduced-motion` 下也保持一致；提示条是"可选动作"，
//    用脉冲强调反而像报错。
import { ArrowUp } from 'lucide-react'
import { badgeText } from '@/lib/community/updates'

interface Props {
  count: number
  onRefresh: () => void
}

export default function NewPostsBanner({ count, onRefresh }: Props) {
  const label = badgeText(count)
  if (!label) return null
  return (
    <button
      type="button"
      data-new-posts-banner
      onClick={onRefresh}
      className="flex w-full items-center justify-center gap-2 rounded-xl border border-amber/40 bg-amber/10 px-3 py-2 text-12 font-medium text-amber transition-colors hover:bg-amber/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber/40"
    >
      <ArrowUp size={13} aria-hidden="true" />
      有 {label} 篇新投稿 · 点击刷新
    </button>
  )
}
