// ============ 页签引导托管策略（轻量无依赖） ============
// 与 guides.ts 内容表解耦，避免 App 冷启动仅为了判断「是否自管」就把全量引导与手册注册表拖入首屏。

/**
 * 由**页面组件自己**托管引导的页签（它们知道数据何时真正就绪）。
 * 名单里的页如果 App 层再托管一次，就会出现两层卡片同时弹；两处托管必须互斥。
 */
export const SELF_MANAGED_GUIDE_TABS: ReadonlySet<string> = new Set(['positioning', 'editor', 'foreshadow'])

/** 该页签的引导是否由 App 层统一托管（侧栏「本页指引」按钮据此决定是否显示） */
export function guideHostedAtAppLevel(tabId: string): boolean {
  return !SELF_MANAGED_GUIDE_TABS.has(tabId)
}
