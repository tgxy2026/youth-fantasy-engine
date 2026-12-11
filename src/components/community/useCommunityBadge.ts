// ============ 投稿广场 · 角标读取 hook（3.9.1）============
//
// 只做一件事：把模块级快照桥到 React。组件**不写**这个 store —— 写入口是
// `badgeStore` 里的 `markSquareBadgeRead()` / `markMineBadgeRead()` / `refreshCommunityBadgeNow()`，
// 这样「谁来清角标」只有一处定义，不会出现两个面板各清一次却语义不同。
import { useSyncExternalStore } from 'react'
import { getSnapshot, subscribe, type CommunityBadgeSnapshot } from '@/lib/community/badgeStore'

export function useCommunityBadge(): CommunityBadgeSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
