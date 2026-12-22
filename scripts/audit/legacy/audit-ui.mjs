process.env.YFE_AUDIT_FULL ??= '1'
// UI 布局/设计一致性审查扫描器（只读）—— 补「UI 是否规范协调」这一维
// 用法：node .workbuddy/tmp/audit-ui.mjs [工作区路径]
// 只查**能确定性判定**的那半：`UI 好不好看`判不了，`UI 是不是用了同一套 token`能判。
// 另一半（两列等高、输入框被挤窄、点击真能通）归 novel-studio-ui-livecheck。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = (process.argv[2] || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')).replace(/\\/g, '/')
const SRC = path.join(ROOT, 'src')

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}
const rel = f => path.relative(ROOT, f).replace(/\\/g, '/')
const files = walk(SRC)
const src = new Map()
for (const f of files) src.set(f, fs.readFileSync(f, 'utf8'))

/**
 * 逐字符剥离注释，保留行结构与字符串内容。
 * ⚠️ 不剥的话：注释里的「#031 定期提醒」「#012 备份策略」会被当成十六进制色瞒报成一片
 *    （实测 U2 前 12 条全是这种），而 className 住在字符串里、剥了照样能扫。
 */
function stripComments(s) {
  let out = ''
  let i = 0
  const n = s.length
  let st = 'code'
  while (i < n) {
    const c = s[i], c2 = s[i + 1]
    if (st === 'code') {
      if (c === '/' && c2 === '/') { st = 'line'; out += '  '; i += 2; continue }
      if (c === '/' && c2 === '*') { st = 'block'; out += '  '; i += 2; continue }
      if (c === "'") { st = 'sq'; out += c; i++; continue }
      if (c === '"') { st = 'dq'; out += c; i++; continue }
      if (c === '`') { st = 'tpl'; out += c; i++; continue }
      out += c; i++; continue
    }
    if (st === 'line') { if (c === '\n') { st = 'code'; out += c; i++; continue } out += ' '; i++; continue }
    if (st === 'block') { if (c === '*' && c2 === '/') { st = 'code'; out += '  '; i += 2; continue } out += (c === '\n' ? '\n' : ' '); i++; continue }
    if (c === '\\') { out += c + (c2 ?? ''); i += 2; continue }
    if ((st === 'sq' && c === "'") || (st === 'dq' && c === '"') || (st === 'tpl' && c === '`')) { st = 'code'; out += c; i++; continue }
    out += c; i++; continue
  }
  return out
}
const masked = new Map()
for (const f of files) masked.set(f, stripComments(src.get(f)))

const out = []
const P = s => out.push(s)
const escTxt = s => s.replace(/\s+/g, ' ').trim()

// 主题 token：项目用了自定义色板（bg-ink-*, bg-amber/* 等），凡是绕过这些直接用 Tailwind 默认色板的，
// 深色模式一换皮就会"某个角落突然一块白/一块黑"。
const RISKY = /(?:^|[\s"])(?:hover:|focus:|active:|dark:)*(?:bg|text|border|ring|divide|from|to|via|shadow|fill|stroke|decoration|outline|caret|accent)-(?:white|black|gray-\d{2,3}|slate-\d{2,3}|neutral-\d{2,3}|zinc-\d{2,3}|stone-\d{2,3})(?:\/[\d.]+)?(?=[\s"]|$)/g

// ── U1. 硬编码颜色（绕过主题 token）───────────────────────────────
{
  /**
   * 已判定「这里本来就该用默认色」的位置（2026-11-18 · 精确到「文件 x 类名」）。
   *
   * U1 的立意是「背景/边框/正文色要走 ink/amber token，否则换皮肤时一块补丁」。
   * 但彩色实心面上的对比文字与遮罩必须写死：它们不是主题色，是对比度与压暗本身。
   *   - 实心 danger/success 按钮、rose 角标上的白字 -> 换成 token 会失去对比；
   *   - 模态/抽屉的 bg-black/NN 遮罩 -> 它要的就是「压暗一切」，与主题无关；
   *   - 封面照片上的 text-white/90 小图标 -> 底下是图片，token 无从保证可读。
   * 精确到类名：同一文件里再出现别的默认色（如 bg-white）仍然会报。
   * 新增豁免必须写清「为什么这个类不能走 token」。
   */
  const SEMANTIC_COLOR_EXEMPT = new Map([
    ['src/components/common/Button.tsx', { classes: ['text-white'], why: '实心 danger/success 按钮上的白字：底下是饱和色块，token 无法保证对比度' }],
    ['src/components/app/WriteLockBanner.tsx', { classes: ['text-white', 'text-white/85', 'text-white/70'], why: '红底警示横幅上的文字与次要行：底色 bg-red-700，白字才是可读组合' }],
    ['src/components/outline/StoryTimeline.tsx', { classes: ['text-white'], why: 'rose-500 角标上的白字（时间倒流警示），同上' }],
    ['src/components/app/ProjectHub.tsx', { classes: ['text-white/90', 'bg-black/60'], why: '封面照片上的悬浮操作条：底下是图片，只能压暗 + 白字保证可读' }],
    ['src/components/dialogs/Modal.tsx', { classes: ['bg-black/60', 'bg-black/45'], why: '模态遮罩：作用就是把底下压暗，与主题 token 无关' }],
    ['src/components/community/CommunitySquare.tsx', { classes: ['bg-black/60'], why: '浮层模式遮罩，同上' }],
    ['src/App.tsx', { classes: ['bg-black/60'], why: '懒加载 Suspense 的全屏遮罩，同上' }],
  ])
  const exempted = []
  const hits = []
  for (const f of files) {
    const rule = SEMANTIC_COLOR_EXEMPT.get(rel(f))
    const lines = masked.get(f).split(/\r?\n/)
    lines.forEach((l, i) => {
      for (const mm of l.matchAll(RISKY)) {
        const cls = mm[0].trim()
        if (rule && rule.classes.includes(cls)) { exempted.push(`${rel(f)}:${i + 1}`); continue }
        hits.push({ f: rel(f), i: i + 1, cls, l: escTxt(l).slice(0, 80) })
      }
    })
  }
  const byCls = new Map()
  for (const h of hits) {
    if (!byCls.has(h.cls)) byCls.set(h.cls, [])
    byCls.get(h.cls).push(h)
  }
  const risky = new Set(['bg-white', 'bg-black', 'text-black', 'text-white', 'bg-gray-100', 'bg-gray-50', 'border-gray-200', 'divide-gray-200'])
  P(`\n── U1. 直接使用 Tailwind 默认色板（${hits.length} 处 / ${byCls.size} 种）──`)
  P('  判读：项目自定义了 ink/amber 色板。直接写 gray-*/white/black 的，换深色皮肤时会"一块补丁"；走 token 才随主题变。')
  P('  先看这几种最容易露馅的：')
  for (const [cls, arr] of [...byCls.entries()].sort((a, b) => b[1].length - a[1].length)) {
    if (!risky.has(cls)) continue
    P(`  ▸ ${cls} ×${arr.length}   ${arr.slice(0, 2).map(x => `${x.f}:${x.i}`).join(' / ')}`)
  }
  if (exempted.length) {
    P(`  🏛 已判定「必须写死」的对比/遮罩色 ${exempted.length} 处（不进候选）：`)
    for (const [file, rule] of SEMANTIC_COLOR_EXEMPT) {
      const n = exempted.filter(x => x.startsWith(file + ':')).length
      if (n) P(`     ${n} 处 · ${file} — ${rule.why}`)
    }
  }
  P('  其余（按频次）：' + [...byCls.entries()].filter(([c]) => !risky.has(c)).sort((a, b) => b[1].length - a[1].length).slice(0, 10).map(([c, a]) => `${c}×${a.length}`).join('、'))
  if (!hits.length) P('  ✅ 全部走主题 token')
}

// ── U2. 硬编码十六进制色 ──────────────────────────────────────────
/**
 * 🏛 已判定「这里本来就该写色值」的文件（2026-11-18 审计项 11）。
 *
 * 上一版把下面这些也报成硬编码色，共 100/101 处 —— 那不是债，是**颜色真源**：
 *   · `src/lib/settings/palette.ts` —— 调色板定义（主题 token 就是从这里生成的）；
 *   · `src/lib/settings/theme.ts`   —— 主题色板与 `--graph-*` 的取值来源；
 *   · `src/lib/tavern/exportDoc.ts` —— 生成 Word/HTML 文档，外部格式不认 CSS 变量；
 *   · `CustomThemeDialog` 的 `ACCENT_PLACEHOLDER` —— 输入框示例值。
 * 把它们报成问题，只会让人每轮都重新判一次「这些是不是该改」，最后必然被当噪音无视。
 * 🔴 新增条目必须写清为什么：写不出的就不该进表（与死代码 KEEP 同一纪律）。
 */
const HEX_TOKEN_SOURCES = new Map([
  ['src/lib/settings/palette.ts', '调色板定义本身：主题 token 由它生成'],
  ['src/lib/settings/theme.ts', '主题色板 / --graph-* 的取值来源'],
  ['src/lib/tavern/exportDoc.ts', '导出 Word/HTML：外部文档不认 CSS 变量'],
])
const HEX_TOKEN_LINES = new Map([
  ['src/components/settings/CustomThemeDialog.tsx', /ACCENT_PLACEHOLDER\s*=\s*'#[0-9a-fA-F]{3,8}'/],
])
{
  const hits = []
  for (const f of files) {
    if (HEX_TOKEN_SOURCES.has(rel(f))) continue
    masked.get(f).split(/\r?\n/).forEach((l, i) => {
      // ⚠️ 只认 CSS 色值形态，避开注释里的「#031 提醒」——已剥注释，这里再加一道保险
      const lineRule = HEX_TOKEN_LINES.get(rel(f))
      if (lineRule && lineRule.test(l)) return
      for (const mm of l.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
        if (/^#\d{3}$/.test(mm[0])) continue
        hits.push({ f: rel(f), i: i + 1, l: escTxt(l).slice(0, 80) })
      }
    })
  }
  P(`\n── U2. 硬编码十六进制色（${hits.length} 处）──`)
  P('  判读：改主题时不会跟着变。SVG 里的大多是图谱配色，应走 `--graph-*`。')
  for (const h of (process.env.YFE_AUDIT_FULL === '1' ? hits : hits.slice(0, 12))) P(`  ▸ ${h.f}:${h.i}  ${h.l}`)
  if (!hits.length) P('  ✅ 无硬编码色值')
}

// ── U3. 任意值（Tailwind arbitrary）──────────────────────────────
// `p-[13px]` 意味着跳出了间距/字号阶梯 —— 设计失去栅格。
{
  // ⚠️ 整份项目上千处任意值，逐条打印等于没有信息。按「值」聚合才有判读价值：
  //    某个 px 字号出现几百次 ⇒ 说明**缺一条字号阶梯**；而零散的一次性值才是真的栅格外。
  const hits = []
  const tally = new Map()   // 类名 → {n, files}
  const RE = /\b(?:p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|gap|gap-x|gap-y|space-x|space-y|w|h|min-w|min-h|max-w|max-h|text)-\[([^\]]+)\]/g
  for (const f of files) {
    masked.get(f).split(/\r?\n/).forEach((l, i) => {
      for (const mm of l.matchAll(RE)) {
        hits.push({ f: rel(f), i: i + 1, cls: mm[0], l: escTxt(l).slice(0, 70) })
        if (!tally.has(mm[0])) tally.set(mm[0], { n: 0, files: new Set() })
        const t = tally.get(mm[0]); t.n++; t.files.add(rel(f))
      }
    })
  }
  P(`\n── U3. Tailwind 任意值 ${hits.length} 处（${tally.size} 种 · 跳出栅格）──`)
  P('  判读：某个值出现几百次 ⇒ 缺少的是**一条阶梯**（应写进 tailwind.config），不是逐个改；零散的一次性值才是真例外。')
  const top = [...tally.entries()].sort((a, b) => b[1].n - a[1].n)
  for (const [cls, t] of (process.env.YFE_AUDIT_FULL === '1' ? top : top.slice(0, 14))) P(`  ▸ ${String(t.n).padStart(4)} ×  ${cls.padEnd(16)} （${t.files.size} 文件）`)
  const fonts = [...new Set(hits.map(h => h.cls).filter(c => /^text-\[(\d+)px\]$/.test(c)).map(c => c.match(/\d+/)[0]))].sort((a, b) => a - b)
  if (fonts.length) P(`  字号阶梯现状：用了 ${fonts.length} 种 px 字号（${fonts.join('/')}）—— 建议收敛到 4~5 档并写进 theme`)
  if (!hits.length) P('  ✅ 无任意值')
}

// ── U4. 重复 className（该抽组件了）──────────────────────────────
{
  const buckets = new Map()
  for (const f of files) {
    for (const mm of src.get(f).matchAll(/className="([^"]{40,})"/g)) {
      const cls = mm[1].replace(/\s+/g, ' ').trim()
      if (!buckets.has(cls)) buckets.set(cls, new Set())
      buckets.get(cls).add(rel(f))
    }
  }
  const dup = [...buckets.entries()].filter(([, s]) => s.size >= 2 && true).sort((a, b) => b[1].size - a[1].size)
  const flat = new Map()
  for (const f of files) {
    for (const mm of src.get(f).matchAll(/className="([^"]{40,})"/g)) {
      const cls = mm[1].replace(/\s+/g, ' ').trim()
      if (!flat.has(cls)) flat.set(cls, [])
      flat.get(cls).push(rel(f))
    }
  }
  const top = [...flat.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 8)
  P(`\n── U4. 重复 className TOP8（同一串 ≥40 字符到处贴）──`)
  P('  判读：同一串装饰类在 N 处手写 = 改样式要改 N 次，且必然演化出细微差异。抽成组件/常量类。')
  for (const [cls, fs2] of top) {
    const uniq = [...new Set(fs2)]
    P(`  ▸ ×${fs2.length}（${uniq.length} 文件）  ${cls.slice(0, 90)}`)
  }
}

// ── U5. 可访问性 / 交互可达性 ─────────────────────────────────────
{
  const noLabel = [], noAlt = [], fakeBtn = []
  // 🔴 注释里的标签不是代码：SafeImage 的文件头与 props 说明里都写了 `<img>`，
  //    不跳注释行会稳定误报 2 处「缺 alt」（2026-11-04 复核实测）。
  const isComment = l => /^\s*(?:\*|\/\/|\/\*|\{\/\*)/.test(l)
  for (const f of files) {
    const s = src.get(f)
    s.split(/\r?\n/).forEach((l, i) => {
      if (isComment(l)) return
      const at = `${rel(f)}:${i + 1}`
      // 图标按钮：Button 开了 iconOnly 或有 aria-label/title 才算可读
      if (/<(?:button|Button)\b/.test(l) && /iconOnly/.test(l)) {
        if (!/aria-label|title=/.test(l) && !/aria-label|title=/.test(s.slice(s.indexOf('\n', s.indexOf(l)) + 1, s.indexOf(l) + 400))) noLabel.push(at)
      }
      if (/<img\b/.test(l) && !/alt=/.test(l) && !/alt=/.test(s.slice(s.indexOf(l), s.indexOf(l) + 300))) noAlt.push(at)
      // 「点外部关闭」的装饰遮罩带 aria-hidden：朗读器本就忽略它，关闭另有 Esc / 再点触发键两条路径，
      // 不是"假按钮"（2026-09-22 六维审计 U5 已判，2026-11-04 复核重申）。
      if (/<(?:div|span)\b[^>]*onClick=/.test(l)) {
        const near = s.slice(s.indexOf(l), s.indexOf(l) + 300)
        if (!/role=|tabIndex=/.test(near) && !/aria-hidden/.test(near)) fakeBtn.push(at)
      }
    })
  }
  P(`\n── U5. 可访问性 / 交互可达性 ──`)
  P(`  ▸ 图标按钮缺 aria-label/title（${noLabel.length}）：朗读器读不出用途，hover 也无从知道作用`)
  for (const x of (process.env.YFE_AUDIT_FULL === '1' ? noLabel : noLabel.slice(0, 10))) P(`       ${x}`)
  P(`  ▸ <img> 缺 alt（${noAlt.length}）`)
  for (const x of (process.env.YFE_AUDIT_FULL === '1' ? noAlt : noAlt.slice(0, 8))) P(`       ${x}`)
  P(`  ▸ 可点击的 div/span 无 role/tabIndex（${fakeBtn.length}）：键盘不可达、屏幕阅读器不识别`)
  for (const x of (process.env.YFE_AUDIT_FULL === '1' ? fakeBtn : fakeBtn.slice(0, 10))) P(`       ${x}`)
  if (!noLabel.length && !noAlt.length && !fakeBtn.length) P('  ✅ 未发现明显可访问性缺口')
}

// ── U6. 超长 className（可读性 / 设计一致性）──────────────────────
{
  const long = []
  for (const f of files) {
    for (const mm of src.get(f).matchAll(/className="([^"]{40,})"/g)) {
      const cls = mm[1].replace(/\s+/g, ' ').trim()
      const n = cls.split(' ').length
      if (n >= 14) long.push({ f: rel(f), n, cls: cls.slice(0, 100), i: src.get(f).slice(0, mm.index).split('\n').length })
    }
  }
  long.sort((a, b) => b.n - a.n)
  P(`\n── U6. 超长 className TOP10（≥14 个工具类）──`)
  P('  判读：不是错误，但长到这份上通常意味着"这段视觉会被复制到别处" → 正是该抽组件的位置（与 U4 呼应）。')
  for (const x of (process.env.YFE_AUDIT_FULL === '1' ? long : long.slice(0, 10))) P(`  ▸ ${x.n} 类  ${x.f}:${x.i}  ${x.cls}`)
  if (!long.length) P('  ✅ 无超长类名')
}

console.log(out.join('\n'))
console.log('\n⚠️ U1/U3/U4 是「候选」不是「违规」：个别地方有意用默认值（如 SVG 导图、第三方容器）属正常，抽 3~5 条确认。')
const { printSupplement } = await import('../compat.mjs')
printSupplement(ROOT, 'ui')
