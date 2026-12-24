/**
 * O5-1 / O5-2 CodeMirror 6 单核正文编辑器回归与静态契约校验
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { Decoration } from '@codemirror/view'
import { buildCm6DecorationSet } from '@/lib/editor/cm6Decorations'

let pass = 0
let fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const collect = (set: ReturnType<typeof buildCm6DecorationSet>, docLen: number) => {
  const marks: Array<{ from: number; to: number; cls?: string; ghostText?: string }> = []
  set.between(0, docLen, (from, to, val) => {
    const spec = val.spec as { class?: string; widget?: { text?: string } }
    marks.push({ from, to, cls: spec.class, ghostText: spec.widget?.text })
  })
  return marks
}

// 1. 空文档与无装饰：返回 Decoration.none
{
  const s0 = buildCm6DecorationSet(0, { ranges: [{ start: 0, end: 5, kind: 'ref-mark' }], focusDim: true })
  ok('空文档且无 ghost 时返回 Decoration.none', s0 === Decoration.none)

  const sGhostOnly = buildCm6DecorationSet(0, { ranges: [], focusDim: false, ghost: { text: '续写一句', at: 100 } })
  const items = collect(sGhostOnly, 0)
  ok('空文档带 ghost 时挂到 0 偏移 Widget', items.length === 1 && items[0].from === 0 && items[0].ghostText === '续写一句', JSON.stringify(items))
}

// 2. focusDim 重叠区间合并 + 首尾残段暗化
{
  const docLen = 20
  const set = buildCm6DecorationSet(docLen, {
    ranges: [
      { start: 3, end: 8, kind: 'focus-active' },
      { start: 6, end: 12, kind: 'focus-active' },
      { start: -5, end: 25, kind: 'tts-active' },
    ],
    focusDim: true,
  })
  const items = collect(set, docLen)
  const dims = items.filter(i => i.cls === 'deco-dim')
  const focuses = items.filter(i => i.cls === 'deco-focus')
  const tts = items.filter(i => i.cls === 'deco-tts')
  ok('重叠 focus-active 合并为单段且首尾套用 deco-dim',
    dims.length === 2
    && dims[0].from === 0 && dims[0].to === 3
    && dims[1].from === 12 && dims[1].to === 20
    && focuses.length === 1 && focuses[0].from === 3 && focuses[0].to === 12
    && tts.length === 1 && tts[0].from === 0 && tts[0].to === 20,
    JSON.stringify(items))
}

// 3. focusDim 开启但无焦点区间：整章暗化
{
  const set = buildCm6DecorationSet(15, { ranges: [], focusDim: true })
  const items = collect(set, 15)
  ok('focusDim 且无焦点段落时全文套用 deco-dim',
    items.length === 1 && items[0].cls === 'deco-dim' && items[0].from === 0 && items[0].to === 15)
}

// 4. 五通道共存 + 越界区间防御 + ghost 夹持
{
  const docLen = 10
  const set = buildCm6DecorationSet(docLen, {
    ranges: [
      { start: 0, end: 10, kind: 'focus-active' },
      { start: 2, end: 6, kind: 'tts-active' },
      { start: 1, end: 5, kind: 'note-anchor' },
      { start: 4, end: 9, kind: 'style-warn' },
      { start: 0, end: 2, kind: 'ref-mark' },
      { start: 5, end: 5, kind: 'ref-mark' }, // 零宽防御：跳过
    ],
    focusDim: true,
    ghost: { text: '下一页风起', at: 999 },
  })
  const items = collect(set, docLen)
  const classes = new Set(items.map(i => i.cls).filter(Boolean))
  const ghostItem = items.find(i => i.ghostText === '下一页风起')
  ok('五通道完整写入并跳过零宽区间',
    classes.size === 5 && items.filter(i => i.cls).length === 5,
    JSON.stringify(items))
  ok('ghost 超出文档末尾时夹持到 docLen', !!ghostItem && ghostItem.from === docLen && ghostItem.to === docLen)
}

// 5. 架构静态守卫：单核接入、零 HTML 叠层、零 mirror/ghost DOM
{
  const root = process.cwd()
  const novelEditor = readFileSync(path.join(root, 'src/components/editor/NovelEditor.tsx'), 'utf8')
  const cm6Comp = readFileSync(path.join(root, 'src/components/editor/CodeMirrorProseEditor.tsx'), 'utf8')
  const decoSrc = readFileSync(path.join(root, 'src/lib/editor/decorations.ts'), 'utf8')

  ok('NovelEditor 已接入 CodeMirrorProseEditor 且无 textarea/mirrorRef/highlightRef/ghostRef',
    novelEditor.includes('<CodeMirrorProseEditor')
    && !/<textarea\b/.test(novelEditor)
    && !novelEditor.includes('mirrorRef')
    && !novelEditor.includes('highlightRef')
    && !novelEditor.includes('ghostRef')
    && !novelEditor.includes('dangerouslySetInnerHTML'))
  ok('NovelEditor 工具栏撤销/恢复走 EditorSurface 原生栈',
    novelEditor.includes('taRef.current?.undo()') && novelEditor.includes('taRef.current?.redo()'))
  ok('CodeMirrorProseEditor 具备软换行、无障碍标签、历史栈与 UI 缩放折算',
    cm6Comp.includes('EditorView.lineWrapping')
    && cm6Comp.includes("'aria-label': '正文编辑区'")
    && cm6Comp.includes("'data-prose-editor': '1'")
    && cm6Comp.includes('history()')
    && cm6Comp.includes('foldPx(')
    && cm6Comp.includes('currentUiZoom()'))
  ok('CodeMirrorProseEditor 将业务 keydown 设为 Prec.highest（防 defaultKeymap 吞掉 Ctrl+Enter / → / Enter）',
    /Prec\.highest\(EditorView\.domEventHandlers\(\{\s*keydown\(event\)/.test(cm6Comp))
  ok('CodeMirrorProseEditor 切章同步不污染撤销栈且 replaceRange/beforeinput 滚动光标入视口',
    cm6Comp.includes('Transaction.addToHistory.of(false)')
    && (cm6Comp.match(/scrollIntoView:\s*true/g) ?? []).length >= 2)
  ok('decorations.ts 已移除 12 万字截断与 HTML 拼接',
    !decoSrc.includes('renderDecoratedHtml') && !decoSrc.includes('isDecorationTooLong'))
}

console.log(`\n———— cm6Editor：${pass} 通过 / ${fail} 失败 ————`)
if (fail > 0) process.exitCode = 1
