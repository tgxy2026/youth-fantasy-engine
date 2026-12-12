// 3.9.2 · Stage 0 / CM6 单核：统一装饰管线（scanRefRanges + buildCm6DecorationSet）、段落聚焦与 TTS 选区朗读
import { scanRefRanges } from '@/lib/editor/decorations'
import { buildCm6DecorationSet } from '@/lib/editor/cm6Decorations'
import { scanLeftmostLongest, scanAllPatterns } from '@/lib/editor/ahoCorasick'
import { getParagraphRangeForSelection } from '@/lib/editor/paragraphRange'
import { createTtsReader, splitTtsSegments, type TtsSynth, type TtsUtterance } from '@/lib/editor/ttsReader'
import { runEditorScanRefs, runEditorProseTelemetry } from '@/lib/workers/editorCompute'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

// ---------- 1. decorations：CM6 多通道嵌套、focusDim 暗化与超长正文支持 ----------
{
  const collectSpecs = (set: ReturnType<typeof buildCm6DecorationSet>, docLen: number) => {
    const out: Array<{ from: number; to: number; className: string }> = []
    set.between(0, docLen, (from, to, value) => {
      const cls = (value.spec as { class?: string }).class
      if (cls) out.push({ from, to, className: cls })
    })
    return out
  }

  const text = '林尘<script>看向青莲宗。'
  const { ranges, hits } = scanRefRanges(text, ['林尘', '青莲', '青莲宗'])
  ok('scanRefRanges 按长度降序优先命中长名「青莲宗」', hits.includes('青莲宗') && !hits.includes('青莲'), JSON.stringify(hits))

  const set = buildCm6DecorationSet(text.length, {
    ranges: [
      ...ranges,
      { start: 0, end: text.length, kind: 'focus-active' },
      { start: 0, end: 13, kind: 'tts-active' },
    ],
    focusDim: true,
  })
  const specs = collectSpecs(set, text.length)
  ok('CM6 DecorationSet 同时保留 focus / tts / ref-mark',
    specs.some(s => s.className === 'deco-focus')
    && specs.some(s => s.className === 'deco-tts')
    && specs.some(s => s.className === 'ref-mark'), JSON.stringify(specs))

  const dimText = '第一段。\n第二段。'
  const dimSet = buildCm6DecorationSet(dimText.length, {
    ranges: [{ start: 5, end: 9, kind: 'focus-active' }],
    focusDim: true,
  })
  const dimSpecs = collectSpecs(dimSet, dimText.length)
  ok('段落聚焦时非聚焦段套用 deco-dim，聚焦段套用 deco-focus',
    dimSpecs.some(s => s.className === 'deco-dim' && s.from === 0 && s.to === 5)
    && dimSpecs.some(s => s.className === 'deco-focus' && s.from === 5 && s.to === 9), JSON.stringify(dimSpecs))

  const huge = '林尘' + '字'.repeat(130_000) + '青莲宗'
  const hugeScan = scanRefRanges(huge, ['林尘', '青莲宗'])
  ok('CM6 单核后超 12 万字正文不再降级（仍完整命中引用名）',
    hugeScan.ranges.length === 2 && hugeScan.hits.includes('林尘') && hugeScan.hits.includes('青莲宗'))

  // 全部 5 种通道（ref + style + note + tts + focus）同时重叠
  const multiText = '林尘骤然停步'
  const multiSet = buildCm6DecorationSet(multiText.length, {
    ranges: [
      { start: 0, end: 6, kind: 'focus-active' },
      { start: 0, end: 6, kind: 'tts-active' },
      { start: 0, end: 4, kind: 'note-anchor' },
      { start: 2, end: 4, kind: 'style-warn' },
      { start: 0, end: 2, kind: 'ref-mark' },
    ],
    focusDim: true,
  })
  const multiClasses = new Set(collectSpecs(multiSet, multiText.length).map(s => s.className))
  ok('五路装饰任意局部重叠均完整注入 DecorationSet',
    multiClasses.has('ref-mark')
    && multiClasses.has('deco-style-warn')
    && multiClasses.has('deco-note')
    && multiClasses.has('deco-tts')
    && multiClasses.has('deco-focus'), JSON.stringify([...multiClasses]))
}

// ---------- 2. paragraphRange：自然段与跨段选区 ----------
{
  const text = '第一段内容\r\n第二段内容\n第三段内容'
  const r1 = getParagraphRangeForSelection(text, 2, 2)
  ok('光标在首段返回首段（剥离 \\r）', !!r1 && text.slice(r1.start, r1.end) === '第一段内容', JSON.stringify(r1))

  const r2 = getParagraphRangeForSelection(text, 8, 15)
  ok('跨段选区覆盖多段完整内容', !!r2 && text.slice(r2.start, r2.end) === '第二段内容\n第三段内容', JSON.stringify(r2))

  const r3 = getParagraphRangeForSelection('甲\n乙', 0, 2)
  ok('三击整行选中含尾部换行符时不点亮下一段', !!r3 && '甲\n乙'.slice(r3.start, r3.end) === '甲', JSON.stringify(r3))
}

// ---------- 3. ttsReader.playRange：仅朗读选中段落 ----------
{
  const spoken: TtsUtterance[] = []
  const synth: TtsSynth = {
    speak: u => spoken.push(u),
    cancel: () => undefined,
    pause: () => undefined,
    resume: () => undefined,
    getVoices: () => [],
  }
  const reader = createTtsReader({
    synth,
    makeUtterance: text => ({ text, rate: 1, voice: null, onstart: null, onend: null, onerror: null }),
  })
  const doc = '第一句。第二句。第三句。'
  reader.setSegments(splitTtsSegments(doc))
  const started = reader.playRange(4, 8)
  ok('playRange 成功启动选区朗读', started && spoken.length === 1 && spoken[0].text === '第二句。')
  spoken[0].onend?.()
  ok('playRange 读完选区后自动停止，不继续读第三句',
    spoken.length === 1 && reader.snapshot().state === 'done' && reader.snapshot().message.includes('选中段落'))
}

// ---------- 4. editorCompute Worker 分发入口直测 ----------
{
  const scan = runEditorScanRefs({ text: '林尘进入青莲宗。', names: ['林尘', '青莲宗'] })
  ok('runEditorScanRefs 返回命中区间', scan.ranges.length === 2 && scan.hits.length === 2)
  const tel = runEditorProseTelemetry({ text: '“走吧。”林尘说。', badHabits: ['林尘'] })
  ok('runEditorProseTelemetry 返回对话统计与命中', tel.dialogueRatio > 0 && tel.habitHits.length === 1)
}

// ---------- 5. Aho-Corasick 与长度降序正则严格等价性及长章吞吐基准 ----------
{
  const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const regexLeftmostLongest = (text: string, names: string[]) => {
    const dict = [...new Set(names.map(n => n.trim()).filter(n => n.length >= 2))].sort((a, b) => b.length - a.length)
    const re = new RegExp(`(${dict.map(escapeRe).join('|')})`, 'g')
    const out: Array<{ start: number; end: number; pattern: string }> = []
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      if (m[0].length === 0) { re.lastIndex++; continue }
      out.push({ start: m.index, end: m.index + m[0].length, pattern: m[0] })
    }
    return out
  }

  const edgeNames = ['林尘', '林尘雪', '尘雪风', '尘雪风雷', 'a+b', 'a+b*c', '青莲宗']
  const edgeText = '林尘雪风 a+b*c a+b 林尘雪风雷 青莲宗 林尘 '
  const acEdge = scanRefRanges(edgeText, edgeNames).ranges.map(r => `${r.start}:${r.end}:${r.meta}`)
  const reEdge = regexLeftmostLongest(edgeText, edgeNames).map(r => `${r.start}:${r.end}:${r.pattern}`)
  ok('Aho-Corasick 交叉/前缀/正则元字符与降序正则 100% 等价',
    JSON.stringify(acEdge) === JSON.stringify(reEdge), JSON.stringify({ acEdge, reEdge }))

  const hl = scanRefRanges('林尘雪与林尘<x>', ['林尘', '林尘雪'])
  ok('scanRefRanges 走 Aho-Corasick 后区间与命中集合一致',
    hl.ranges.length === 2 && hl.ranges[0].meta === '林尘雪' && hl.ranges[1].meta === '林尘' && hl.hits.length === 2,
    JSON.stringify(hl))

  const multiAll = scanAllPatterns('哈哈哈哈哈...顿时', ['哈哈', '哈哈哈哈', '...'])
  ok('scanAllPatterns 并发统计独立词频与全局正则一致',
    multiAll.get('哈哈')?.length === 2 && multiAll.get('哈哈哈哈')?.length === 1 && multiAll.get('...')?.length === 1)

  const dict250 = Array.from({ length: 250 }, (_, i) => `修仙宗门人物${String(i).padStart(3, '0')}`)
  dict250.push('林尘', '林尘雪', '青莲圣地')
  const chunk = '夜色如墨，林尘雪站在青莲圣地门前，身旁修仙宗门人物042与修仙宗门人物199低声交谈，远方修仙宗门人物007御剑而来。'
  const longText = chunk.repeat(900) // ~50,400 字

  // 预热 LRU 缓存（模拟章节持续编辑场景）
  scanLeftmostLongest(longText, dict250)
  const sortedDict = [...dict250].sort((a, b) => b.length - a.length)

  const t0 = performance.now()
  let acCount = 0
  for (let i = 0; i < 8; i++) acCount = scanLeftmostLongest(longText, dict250).length
  const acMs = performance.now() - t0

  const t1 = performance.now()
  let reCount = 0
  for (let i = 0; i < 8; i++) {
    const re = new RegExp(`(${sortedDict.map(escapeRe).join('|')})`, 'g')
    let cnt = 0
    while (re.exec(longText) !== null) cnt++
    reCount = cnt
  }
  const reMs = performance.now() - t1

  ok(`5万字×250词长章 8 轮等价扫描（AC ${acMs.toFixed(1)}ms vs 交替正则 ${reMs.toFixed(1)}ms，加速 ${(reMs / Math.max(0.01, acMs)).toFixed(1)}×）`,
    acCount === reCount && acCount > 0, `ac=${acCount}, re=${reCount}`)
}

console.log(`\n———— editorDecorations：${pass} 通过 / ${fail} 失败 ————`)
if (fail > 0) process.exitCode = 1
