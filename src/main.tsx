import React from 'react'
import ReactDOM from 'react-dom/client'
import App from '@/App'
import ErrorBoundary from '@/components/common/ErrorBoundary'
import './index.css'
import { installGlobalErrorHooks } from '@/lib/app/errorLog'
import { installWebTabGuard } from '@/lib/app/tabGuard'
import { installMobileHint } from '@/lib/app/mobileHint'
import { installFileDropGuard } from '@/lib/app/dropGuard'
import { initializeAppearance } from '@/lib/settings/appearance'
import { installAuthNavigation } from '@/lib/app/authNavigation'
import { registerChangeWatch } from '@/lib/revision/changeWatch'
// 3.9.1 · 投稿广场提醒：角标与 SSE 订阅都属于「全局后台任务」，与上面的 install* 同类，
// 不能挂进 App.tsx（已 799 行、贴着结构闸 800）—— 这里装配，各处只读 badgeStore。
import { installCommunityBadge } from '@/lib/community/badgeStore'
// 3.9.4 · 表格长文本「悬停看全文」改用主题化浮层（原生 title 是浏览器白框，跟不了主题）
import { installHoverDetail } from '@/lib/ui/hoverDetail'

initializeAppearance()

// 全局错误留痕（2026-10-06 · 可观测性）：脚本错误与未处理的 Promise 拒绝都记进内存环形缓冲，
// 供「关于打赏 → 复制诊断信息」带上。不落盘、不外发、不弹窗（取舍见 lib/errorLog.ts 顶部）。
installGlobalErrorHooks()

// 3.8.0：网页版发布新版本后，老标签页拉取失效懒加载 chunk 时自动刷新自愈（30 秒防重入节流）
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault()
  try {
    const key = 'yfe.preloadReloadAt'
    const now = Date.now()
    const prev = Number(sessionStorage.getItem(key) || '0')
    if (now - prev < 30_000) return
    sessionStorage.setItem(key, String(now))
  } catch { /* sessionStorage 不可用时仍尝试刷新 */ }
  window.location.reload()
})

// 多窗口告知只做同身份活跃窗口探测；写锁与条件写仍由实际存储层决定。
// 网页及便携生效，桌面单进程形态为空操作。
installWebTabGuard()

// 网页版窄屏提示（WEB-11）：界面按桌面布局，手机上基本不可用，这里给一句告知但不阻止访问。
installMobileHint()
installAuthNavigation()

// 3.9.1 · 投稿广场提醒（只在登录且社区可用时真的发请求；游客/便携版零请求）
installCommunityBadge()

// 3.9.4 · 长文本悬停详情（表格 / 图鉴单元格）：全局单例 + 事件委托，零逐格成本
installHoverDetail()

// 3.7.0 · W1：db 变更事实 → 大纲级联影响标记 / 候选过期（消费在 revision/changeWatch，保存侧只发事实）
registerChangeWatch()

// 图片拖拽上传的兜底：拖文件没落进图片区域时，别让浏览器拿它替换整个页面
// （桌面版整页跳走 = 未保存正文当场没了）。只在拖「文件」时拦，不影响章节拖拽调序与正文选区拖动。
installFileDropGuard()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
)
