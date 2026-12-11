// ============ 未读角标组件（3.9.1）============
//
// 直接调用无状态组件函数、检查返回的元素树（不引入 react-dom 渲染器）：
// 本仓库的测试产物被打成 ESM，`react-dom/server` 的 node 入口会在 ESM 下动态
// `require('util')` 而抛错；browser 入口又会把产物体积翻十倍并在本机卡住进程。
// NavBadge / NewPostsBanner 都是纯展示组件，元素树的 props 足以钉住
// 「0 不占位」「99+ 收敛」「读屏文案」「动效走 motion-safe」这四条。
import type { ReactElement, ReactNode } from 'react'
import NavBadge from '@/components/common/NavBadge'
import NewPostsBanner from '@/components/community/NewPostsBanner'
import fs from 'node:fs'
import path from 'node:path'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

/** 组件的 children 可能是字符串、元素或它们的数组：拍平成纯文本 */
function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  const el = node as ReactElement<{ children?: ReactNode }>
  return el.props ? textOf(el.props.children) : ''
}

type Shown = ReactElement<{ className?: string; children?: ReactNode }> | null
const attr = (el: Shown, name: string): string => (el ? String((el.props as unknown as Record<string, unknown>)[name] ?? '') : '')
const badge = (props: Parameters<typeof NavBadge>[0]): Shown => NavBadge(props) as Shown
const banner = (props: Parameters<typeof NewPostsBanner>[0]): Shown => NewPostsBanner(props) as Shown

console.log('\n—— navBadge 用例开始 ——')

ok('① 0 不渲染（不留空占位）', badge({ count: 0 }) === null)
ok('① 负数也不渲染', badge({ count: -2 }) === null)

const three = badge({ count: 3 })
ok('② 数字角标显示数字', textOf(three?.props.children) === '3')
ok('② 读屏文案说明"几篇新投稿"', attr(three, 'aria-label') === '有 3 篇新投稿')
ok('② 挂了稳定的测试钩子', attr(three, 'data-nav-badge') === 'count')
ok('② 有未读才用琥珀色（和普通灰标签区分开）', /bg-amber/.test(String(three?.props.className)))

const many = badge({ count: 150 })
ok('③ 超过 99 收敛成 99+', textOf(many?.props.children) === '99+')
ok('③ 但读屏仍念真实数字（不吞信息）', attr(many, 'aria-label') === '有 150 篇新投稿')
ok('③ 99 本身不收敛', textOf(badge({ count: 99 })?.props.children) === '99')

const dot = badge({ dot: true, count: 42 })
ok('④ 圆点形态不显示数字（侧栏只要"有没有"）', !/\d/.test(textOf(dot?.props.children)))
ok('④ 圆点有自己的读屏文案', attr(dot, 'aria-label') === '有未读内容' && attr(dot, 'data-nav-badge') === 'dot')
ok('④ 动效走 motion-safe（prefers-reduced-motion 下不脉冲）', /motion-safe:animate-pulse/.test(String(dot?.props.className)))

const mine = badge({ count: 2, label: '有 2 条新互动' })
ok('⑤ 可覆盖读屏文案（「我的」是互动数，不是投稿数）', attr(mine, 'aria-label') === '有 2 条新互动')

const dim = badge({ count: 5, dim: true })
ok('⑥ 降级时变灰但仍显示数字（不假装一切正常）',
  textOf(dim?.props.children) === '5' && /bg-ink-600/.test(String(dim?.props.className)))

// ---- 顶部提示条：只提示、不插入 ----
{
  const b3 = banner({ count: 3, onRefresh: () => undefined })
  const bText = textOf(b3?.props.children)
  ok('⑦ 提示条文案说明有几篇并可点击刷新', /有 3 篇新投稿/.test(bText) && /点击刷新/.test(bText))
  ok('⑦ 是按钮（键盘可达），不是纯装饰', attr(b3, 'data-new-posts-banner') === 'true')
  ok('⑦ 0 篇时不渲染', banner({ count: 0, onRefresh: () => undefined }) === null)

  const feed = fs.readFileSync(path.join(process.cwd(), 'src/components/community/FeedPanel.tsx'), 'utf8')
  ok('⑦ 🔴 FeedPanel 不静默 prepend 新帖（只调外壳的重读回调）',
    !/onPublished|post\.published/.test(feed) && /onRequestNewPosts\?\.\(\)/.test(feed))
  ok('⑦ 点提示条会先清角标再重读（避免重读期间还显示旧数字）',
    /markSquareBadgeRead\(\);\s*onRequestNewPosts\?\./.test(feed))
}

console.log(`\nnavBadge: ${pass} passed, ${fail} failed`)
if (fail) process.exitCode = 1
