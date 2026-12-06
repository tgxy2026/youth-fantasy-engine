// ============ 章节树重渲染回归闸（3.6.2 · W4 切章长任务）============
//
// 背景（docs/3.6.2-开发记录-2026-11-21.md §1.5c）：
//   800 章长书里每次切章多出约 88ms 长任务、堆涨约 50MB。CPU profile 采不到（见记录），
//   最终靠逐层排除定位到**三处「与切哪一章无关却跟着切章重渲染 800 行树」**：
//     ① 树组件没 memo → 父组件每次渲染（含每次敲键、切章后的第二次提交）都重渲染整棵树；
//     ② 写回执 effect 依赖 activeId → 每次切章重读库 + setState，再触发一次全树渲染；
//     ③ useResizable 每次返回新对象 → 依赖它的子组件 memo 全失效。
//
// 本闸钉住修复形状。都是**结构闸**，不跑渲染：
//   · 只防"被悄悄改回去"（这轮修的正是最容易被后来者顺手改回去的写法）。
//   · 判据尽量松（允许改名以外的格式差异），宁可少报也不误报。
import fs from 'node:fs'
import path from 'node:path'
import { chapterTreeWindow } from '../src/lib/editor/chapterTreeWindow'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

const tree = read('src/components/editor/NovelEditorChapterTree.tsx')
const editor = read('src/components/editor/NovelEditor.tsx')
const resizable = read('src/lib/app/useResizable.ts')

// ── ① 树组件 memo ──
ok('树组件显式导入 memo', /\bimport\s*\{[^}]*\bmemo\b[^}]*\}\s*from\s*['"]react['"]/.test(tree))
ok('树组件以 memo 包装导出（且唯一默认导出）',
  /export\s+default\s+memo\(\s*NovelEditorChapterTree\s*\)/.test(tree)
  && (tree.match(/export\s+default\b/g) ?? []).length === 1,
  (tree.match(/export\s+default[^\n]*/g) ?? []).join(' | '))

// ── ② 写回执 effect 与 activeId 解耦 ──
// 定位到调用 chapterWriteIssues 的那个 useEffect 块，检查它的依赖数组。
const receiptAt = tree.indexOf('chapterWriteIssues(')
ok('写回执 effect 仍在（chapterWriteIssues 被调用）', receiptAt >= 0)
if (receiptAt >= 0) {
  const before = tree.slice(0, receiptAt)
  const effectAt = before.lastIndexOf('useEffect(')
  const depAt = tree.indexOf(']', receiptAt)
  const effectBody = effectAt >= 0 && depAt > receiptAt ? tree.slice(effectAt, depAt + 1) : ''
  ok('写回执 effect 不再依赖 activeId',
    effectBody.length > 0 && !/\[\s*[^\]]*\bactiveId\b[^\]]*\]/.test(effectBody),
    effectBody.slice(-120))
  ok('写回执 effect 仍拿 chapters 当依赖（保存后才可能变化）',
    /\[\s*chapters\s*\]/.test(effectBody),
    effectBody.slice(-120))
}

// ── ③ 父组件传树的动作全是稳定引用 ──
ok('父组件用 latest-ref 转发树动作',
  /treeActionRef\.current\s*=\s*\{[\s\S]{0,300}openChapter/.test(editor))
const arrowProps = editor.match(/\b(?:openChapter|removeVolume|removeChapter|toggleExcludeNumbering|resetDrag|handleDrop|moveByKeyboard)=\{\s*(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g)
ok('传树的 props 没有内联箭头函数', !arrowProps, (arrowProps ?? []).join(' | '))
ok('树收到的 openChapter 是 useCallback 稳定引用',
  /const\s+treeOpenChapter\s*=\s*useCallback\(/.test(editor) && /openChapter=\{treeOpenChapter\}/.test(editor))
ok('pane 走 useMemo（紧凑模式另开对象也不破坏引用）',
  /const\s+treePane\s*=\s*useMemo\(/.test(editor) && /pane=\{treePane\}/.test(editor))

// ── ④ useResizable 返回值引用稳定 ──
ok('useResizable 返回 useMemo 包装的对象',
  /return\s+useMemo\(\s*\(\s*\)\s*=>\s*\(\s*\{[\s\S]{0,400}onDragStart[\s\S]{0,400}\}\s*\)\s*,/.test(resizable),
  '建议：return useMemo(() => ({ … }), [size, min, max, dragging, onDragStart, adjust, reset, setWidth])')

// ── ⑤ 长篇章节列表：扁平列表记忆化 + 视窗切片 ──
{
  const ids = Array.from({ length: 1000 }, (_, i) => `c${i}`)
  const total = chapterTreeWindow(ids, null, 120)
  ok('🔴 无激活章（首次打开）⇒ 末尾窗口（停在最新章）', total.start === 880 && total.end === 1000, JSON.stringify(total))
  const mid = chapterTreeWindow(ids, 'c500', 120)
  ok('🔴 激活章在窗口中间（上下都留余量）', mid.start === 440 && mid.end === 560, JSON.stringify(mid))
  const head = chapterTreeWindow(ids, 'c0', 120)
  ok('激活章在开头 ⇒ 窗口夹回 0', head.start === 0 && head.end === 120, JSON.stringify(head))
  const tail = chapterTreeWindow(ids, 'c999', 120)
  ok('激活章在末尾 ⇒ 窗口夹到末尾', tail.start === 880 && tail.end === 1000, JSON.stringify(tail))
  const missing = chapterTreeWindow(ids, 'gone', 120)
  ok('激活章不在可见列表（如所在卷被折叠）⇒ 末尾窗口', missing.start === 880 && missing.end === 1000)
  const small = chapterTreeWindow(ids.slice(0, 80), 'c10', 120)
  ok('未超过阈值 ⇒ 全量（start 0 / end 总数）', small.start === 0 && small.end === 80)
  const grown = chapterTreeWindow(ids, 'c500', 240)
  ok('「显示更多」放大窗口仍以激活章为中心', grown.start === 380 && grown.end === 620, JSON.stringify(grown))

  ok('🔴 扁平章节列表只算一次（useMemo，不再渲染期重复 flattenChapters）',
    /const\s+allChapters\s*=\s*useMemo\(\(\)\s*=>\s*flattenChapters\(volumes,\s*chapters\)/.test(tree)
    && (tree.match(/flattenChapters\(volumes,\s*chapters\)/g) ?? []).length === 1,
    (tree.match(/flattenChapters\(volumes,\s*chapters\)/g) ?? []).join(' | '))
  ok('🔴 大列表按窗口切片渲染（visibleChapterIds 过滤）',
    /chapterTreeWindow\(openChapterIds, activeId/.test(tree) && /visibleChapterIds \? chs\.filter/.test(tree))
  ok('窗口提供「显示更多」出口（窗口外的章仍可达）',
    /hiddenBefore/.test(tree) && /hiddenAfter/.test(tree) && /setWindowExtra\(n => n \+ 1\)/.test(tree))
  ok('memo 边界仍保持不变', /export\s+default\s+memo\(\s*NovelEditorChapterTree\s*\)/.test(tree))
}

console.log(`\neditorChapterTreeMemo: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exitCode = 1