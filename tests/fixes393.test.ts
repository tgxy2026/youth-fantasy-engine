// 3.9.3 · 可直接修复项单测：#2 种子校验、#3/#4/#15 卷章树选择器与补绑、#11 AI 辅助规划窗口选模型
import { validateDemoSeedContent } from '@/lib/app/seedData'
import {
  buildLedgerTreeGroups,
  buildOutlineTreeGroups,
  extractChapterNumber,
  filterTreeGroups,
  flattenTreeGroups,
  planBatchOutlineBindings,
  suggestOutlineForChapter,
} from '@/lib/outline/chapterTreePicker'
import { assistModelPrefKey, resolveAssistModel } from '@/lib/ai/aiAssistModel'
import { normalizeChapterGoal, MAX_CHAPTER_GOAL } from '@/lib/editor/writingSpeed'
import { computeCellOutlinePath, computeCellFillPath } from '@/components/world/geoMapGeometry'
import { buildOrthogonalEdgePath, computeConnOffsets, connKindOf, nextConnKind } from '@/lib/outline/plotEdgeRoute'
import { TABS } from '@/lib/schema'
import { findOrphanChapters, reattachOrphanChapters } from '@/lib/db/chapters'
import { buildChoicesMessages, parseChoices } from '@/lib/tavern/choices'
import { appendWorldSection, batchSetWorldSectionStates, EMPTY_WORLD_SETTING, type WorldSetting } from '@/lib/tavern/world'
import { inspectFreeRecall } from '@/lib/tavern/recall'
import { buildPlotSystem } from '@/lib/tavern/enginePlot'
import { DEFAULT_TAVERN_SETTINGS } from '@/lib/tavern/settings'
import { computeHoverDetailPos, resolveHoverDetailContent } from '@/lib/ui/hoverDetail'
import type { AIProvider } from '@/lib/aiCore/core'
import type { CardRecord, Chapter, TableRow, Volume } from '@/lib/types'
import type { FreeSession, TavernMessage, TavernSession } from '@/lib/tavern/types'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

// ---------- 1. #2 种子内容完整性校验 ----------
{
  const full: Record<string, string> = {}
  for (let i = 1; i <= 30; i++) full[`CH${i}`] = `第${i}章正文内容`
  let threw = false
  try { validateDemoSeedContent(full, 30) } catch { threw = true }
  ok('#2 完整 30 章种子校验通过', !threw)

  const broken: Record<string, string> = { ...full, CH12: '   ' }
  delete broken.CH30
  let msg = ''
  try { validateDemoSeedContent(broken, 30) } catch (e) { msg = e instanceof Error ? e.message : String(e) }
  ok('#2 缺失或空章种子直接抛错中止', msg.includes('CH12') && msg.includes('CH30'), msg)
}

// ---------- 2. #3/#4/#15 卷章树选择器与补绑 ----------
{
  ok('extractChapterNumber 支持阿拉伯与中文数字',
    extractChapterNumber('第12章 破境') === 12
    && extractChapterNumber('第十二章 破境') === 12
    && extractChapterNumber('序章') === null)

  const volumes: Volume[] = [
    { id: 'v1', projectId: 'p1', order: 0, title: '第一卷 初入江湖', description: '', createdAt: 1 },
    { id: 'v2', projectId: 'p1', order: 1, title: '第二卷 风云再起', description: '', createdAt: 2 },
  ]
  const chapters: Chapter[] = [
    { id: 'c1', projectId: 'p1', volumeId: 'v1', order: 0, title: '开端', content: '', summary: '', status: '草稿', wordCount: 0, createdAt: 1, updatedAt: 1 },
    { id: 'c2', projectId: 'p1', volumeId: 'v1', order: 1, title: '试炼', content: '', summary: '', status: '草稿', wordCount: 0, createdAt: 1, updatedAt: 1 },
    { id: 'c3', projectId: 'p1', volumeId: 'v2', order: 0, title: '出山', content: '', summary: '', status: '草稿', wordCount: 0, createdAt: 1, updatedAt: 1 },
  ]
  const ledgerRows: TableRow[] = [
    { id: 'ch-c1', projectId: 'p1', tabId: 'chapter-vol-v1', order: 0, data: { 章节号: '第1章', 章节标题: '开端', 一句话事件: '入门' } },
    { id: 'ch-c3', projectId: 'p1', tabId: 'chapter-vol-v2', order: 0, data: { 章节号: '第3章', 章节标题: '出山', 一句话事件: '下山' } },
    { id: 'ch-orphan', projectId: 'p1', tabId: 'chapter-vol-missing', order: 0, data: { 章节号: '第99章', 章节标题: '番外' } },
  ]
  const ledgerGroups = buildLedgerTreeGroups(ledgerRows, volumes)
  ok('#15 台账树按卷分组并归集孤儿行',
    ledgerGroups.length === 3 && ledgerGroups[0].id === 'v1' && ledgerGroups[2].id === '__ungrouped__',
    JSON.stringify(ledgerGroups.map(g => g.id)))

  const cards: CardRecord[] = [
    { id: 'o1', projectId: 'p1', tabId: 'chapter-outline', name: '第1章 开端', order: 0, data: {} },
    { id: 'o2a', projectId: 'p1', tabId: 'chapter-outline', name: '第2章 试炼A', order: 1, data: {} },
    { id: 'o2b', projectId: 'p1', tabId: 'chapter-outline', name: '第2章 试炼B', order: 2, data: {} },
    { id: 'o3', projectId: 'p1', tabId: 'chapter-outline', name: '第3章 出山', order: 3, data: {} },
    { id: 'ox', projectId: 'p1', tabId: 'chapter-outline', name: '未编号临时卡', order: 4, data: {} },
  ]
  const outlineGroups = buildOutlineTreeGroups(cards, volumes, chapters, { ox: 'c3' })
  ok('#4 细纲树支持按章号及已绑定章归卷',
    outlineGroups.find(g => g.id === 'v1')?.items.some(i => i.id === 'o1') === true
    && outlineGroups.find(g => g.id === 'v2')?.items.some(i => i.id === 'ox') === true)

  const filteredByVol = filterTreeGroups(outlineGroups, '第二卷')
  const filteredByItem = filterTreeGroups(outlineGroups, '试炼B')
  ok('filterTreeGroups 命中卷名保留全卷、命中条目只留条目',
    filteredByVol.length === 1 && filteredByVol[0].items.length === 2
    && filteredByItem.length === 1 && filteredByItem[0].items.length === 1 && filteredByItem[0].items[0].id === 'o2b')

  const flat = flattenTreeGroups(outlineGroups, new Set(['v1']))
  ok('flattenTreeGroups 折叠分组时不展开其子项',
    flat.some(r => r.kind === 'group' && r.groupId === 'v1')
    && !flat.some(r => r.kind === 'item' && r.groupId === 'v1'))

  ok('#3 suggestOutlineForChapter 仅唯一章号匹配返回建议，重号返回 null',
    suggestOutlineForChapter(1, cards)?.id === 'o1' && suggestOutlineForChapter(2, cards) === null)

  const plan = planBatchOutlineBindings(chapters, volumes, cards, { c1: 'o1' })
  ok('#3 批量补绑计划准确标出已绑定/重号/可绑定',
    plan[0].status === 'already-bound' && plan[1].status === 'ambiguous' && plan[2].status === 'ready' && plan[2].outlineId === 'o3',
    JSON.stringify(plan))
}

// ---------- 3. #11 AI 辅助规划窗口选模型 ----------
{
  const p1: AIProvider = { id: 'p1', name: '主模型', type: 'openai', baseUrl: 'https://a', apiKey: 'k1', model: 'm1' }
  const p2: AIProvider = { id: 'p2', name: '备选模型', type: 'openai', baseUrl: 'https://b', apiKey: 'k2', model: 'm2' }
  const pBad: AIProvider = { id: 'pbad', name: '残缺模型', type: 'openai', baseUrl: 'https://c', apiKey: '', model: 'm3' }

  ok('#11 prefKey 按项目隔离', assistModelPrefKey('proj-a') !== assistModelPrefKey('proj-b'))

  const rFollow = resolveAssistModel({ choice: '', providers: [p1, p2], activeId: 'p1', acpReady: false })
  ok('#11 跟随全局返回 activeId 对应模型', rFollow.kind === 'api' && rFollow.provider.id === 'p1')

  const rCustom = resolveAssistModel({ choice: 'p2', providers: [p1, p2], activeId: 'p1', acpReady: false })
  ok('#11 窗口指定优先于全局模型', rCustom.kind === 'api' && rCustom.provider.id === 'p2')

  const rMissing = resolveAssistModel({ choice: 'deleted', providers: [p1, p2], activeId: 'p1', acpReady: true })
  ok('#11 指定模型被删时不静默回退全局', rMissing.kind === 'error')

  const rIncomplete = resolveAssistModel({ choice: 'pbad', providers: [p1, pBad], activeId: 'p1', acpReady: false })
  ok('#11 指定模型缺少密钥时明确报错', rIncomplete.kind === 'error')

  const rAcpDown = resolveAssistModel({ choice: 'acp', providers: [p1], activeId: 'p1', acpReady: false })
  ok('#11 指定 ACP 断连时不静默回退 API 模型', rAcpDown.kind === 'error')
}

// ---------- 4. #5/#6 单章目标字数规范化 ----------
{
  ok('#5/#6 normalizeChapterGoal 合法值保留与上限钳制',
    normalizeChapterGoal(2500) === 2500
    && normalizeChapterGoal(0) === 0
    && normalizeChapterGoal(999999) === MAX_CHAPTER_GOAL
    && normalizeChapterGoal(-5) === 3000)
}

// ---------- 5. #12 地图格子外轮廓描边（六边形网格版：跳过内部共享边） ----------
{
  // 2×2 六边形块共 4 格：总 24 边减去 5 条共享边×2 = 14 条外部边界边段
  const square = new Set(['0,0', '1,0', '0,1', '1,1'])
  const sqPath = computeCellOutlinePath(square, 10)
  const segCount = sqPath.split('M').filter(Boolean).length
  ok('#12 2×2 六边形块仅输出 14 条外边界线段，跳过内部共享边', segCount === 14, `${segCount}: ${sqPath}`)

  const single = new Set(['2,3'])
  ok('#12 单格输出完整 6 条六边形外边界', computeCellOutlinePath(single, 10).split('M').filter(Boolean).length === 6)
}

// ---------- 5b. 格子集合的封闭填充路径（整块填充替代逐格描边） ----------
{
  const square = new Set(['0,0', '1,0', '0,1', '1,1'])
  const sqFill = computeCellFillPath(square, 10)
  const sqLoops = sqFill.split('M').filter(Boolean).length
  ok('#12b 2×2 六边形块拼成 1 条闭环（14 个顶点，结尾 Z）',
    sqLoops === 1 && sqFill.endsWith(' Z') && sqFill.split(' L').length === 14, sqFill)

  const triFill = computeCellFillPath(new Set(['0,0', '1,0', '0,1']), 10)
  ok('#12b 三角三格拼成 1 条闭环（12 条边）',
    triFill.split('M').filter(Boolean).length === 1 && triFill.split(' L').length === 12, triFill)

  const ring = new Set(['0,0', '1,0', '2,0', '0,1', '2,1', '0,2', '1,2', '2,2'])
  const ringFill = computeCellFillPath(ring, 10)
  ok('#12b 3×3 环形（中心空洞）拼成外、内 2 条闭环（evenodd 下镂空）',
    ringFill.split('M').filter(Boolean).length === 2, ringFill)

  const one = computeCellFillPath(new Set(['2,3']), 10)
  ok('#12b 单格按 cellPx 缩放并闭合（6 个顶点，M…Z）',
    one.startsWith('M') && one.endsWith(' Z') && one.split(' L').length === 6, one)

  ok('#12b 空集合返回空串（不产畸形 path）', computeCellFillPath(new Set(), 10) === '')
}

// ---------- 5c. 圆角闭环（六边形外轮廓圆角化；默认直边不变） ----------
{
  const sq = new Set(['0,0', '1,0', '0,1', '1,1'])
  const r = computeCellFillPath(sq, 10, 2)
  ok('#12c 2×2 六边形圆角闭环：1 条 M、含 Q 圆角、结尾 Z',
    r.split('M').filter(Boolean).length === 1 && (r.match(/Q/g) ?? []).length >= 10 && r.endsWith(' Z'), r)
  const ring = new Set(['0,0', '1,0', '2,0', '0,1', '2,1', '0,2', '1,2', '2,2'])
  const rr = computeCellFillPath(ring, 10, 2)
  ok('#12c 环形空洞圆角：2 条闭环 + 2 个 Z + 无 NaN',
    rr.split('M').filter(Boolean).length === 2 && (rr.match(/Z/g) ?? []).length === 2 && !/NaN/.test(rr), rr)
  ok('#12c 圆角为 0 时与默认六边形闭环逐字一致（默认行为不变）',
    computeCellFillPath(sq, 10, 0) === computeCellFillPath(sq, 10))
}

// ---------- 6. #17 推演画布正交圆角连线与关系类型 ----------
{
  ok('#17 connKindOf 缺省兼容旧二元组为 cause',
    connKindOf(['a', 'b']) === 'cause'
    && connKindOf(['a', 'b', 'branch']) === 'branch'
    && nextConnKind('cause') === 'branch'
    && nextConnKind('loop') === 'cause')

  const straight = buildOrthogonalEdgePath({ x: 100, y: 200 }, { x: 400, y: 200 })
  ok('#17 同水平线连线退化为直线且不含二次曲线 Q', !straight.d.includes('Q') && straight.mx === 250 && straight.my === 200)

  const ortho = buildOrthogonalEdgePath({ x: 100, y: 100 }, { x: 400, y: 300 }, 8)
  ok('#17 斜向连线走正交圆角折线并支持偏移', ortho.d.includes('Q') && ortho.mx === 258 && ortho.my === 200)

  const offsets = computeConnOffsets([['a', 'b'], ['a', 'c'], ['a', 'd']])
  ok('#17 三条同源连线偏移互不重叠', offsets[0] < offsets[1] && offsets[1] < offsets[2], JSON.stringify(offsets))
}

// ---------- 7. #18 写作规范扩维与信息说明引导 ----------
{
  const styleTab = TABS.find(t => t.id === 'style')
  const fieldCount = styleTab?.modules?.reduce((acc, m) => acc + m.fields.length, 0) ?? 0
  ok('#18 写作规范保留 4 大模块并扩充至 20 个维度',
    styleTab?.modules?.length === 4 && fieldCount === 20,
    JSON.stringify({ mods: styleTab?.modules?.length, fieldCount }))
  ok('#18 精简输入引导落于 description 与 tips',
    !!styleTab?.description.includes('建议 ≤ 40 字') && !!styleTab?.tips?.some(t => t.includes('40 字')))
}

// ---------- 8. #2 孤儿章节体检与补挂 API 导出 ----------
{
  ok('#2 findOrphanChapters 与 reattachOrphanChapters 已暴露',
    typeof findOrphanChapters === 'function' && typeof reattachOrphanChapters === 'function')
}

// ---------- 9. 酒馆规划批 1：动态方向建议、一键收入世界书、剧情推演点名 ----------
{
  const msgs: TavernMessage[] = [
    { id: 's1', role: 'system', content: '系统提示不应泄露', at: 1 },
    { id: 'h1', role: 'assistant', content: '隐藏秘密台词不应泄露', hidden: true, at: 2 },
    ...Array.from({ length: 8 }, (_, idx) => ({
      id: `m${idx}`,
      role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `第${idx + 1}轮对话`,
      at: 10 + idx,
    })),
  ]
  const built = buildChoicesMessages(msgs, ['陈渊', '洛清欢'], 'plot')
  const userContent = built[1]?.content ?? ''
  ok('buildChoicesMessages 过滤 system/hidden 且仅保留最近 6 轮',
    !userContent.includes('系统提示不应泄露')
    && !userContent.includes('隐藏秘密台词不应泄露')
    && !userContent.includes('第1轮对话')
    && !userContent.includes('第2轮对话')
    && userContent.includes('第8轮对话'),
    userContent)

  const parsedJson = parseChoices('{"choices":["试探他的来历","试探他的来历","拔剑逼退对方","转身离开客栈","第四条应截断"]}')
  ok('parseChoices 支持 JSON 解析、去重并限制最多 3 条',
    parsedJson.length === 3 && parsedJson[0] === '试探他的来历' && parsedJson[2] === '转身离开客栈',
    JSON.stringify(parsedJson))

  const parsedLines = parseChoices('1. 先观察周围环境\n2. 询问店小二\n3. 悄悄跟上去')
  ok('parseChoices 支持编号列表兜底解析', parsedLines.length === 3 && parsedLines[1] === '询问店小二')

  const w1 = appendWorldSection(EMPTY_WORLD_SETTING, { title: '青石镇', body: '边境小镇，常年有雾。', keys: ['青石镇', '雾'] })
  ok('appendWorldSection 不可变追加且有关键词时推导为 hit',
    EMPTY_WORLD_SETTING.sections.length === 0
    && w1.sections.length === 1
    && w1.sections[0].state === 'hit'
    && w1.sections[0].keys?.length === 2)

  const sess: TavernSession = {
    id: 'ts1', title: '测试推演', mode: 'immersive',
    anchorChapterId: 'ch1', anchorChapterLabel: '第1章',
    cast: [
      { cardId: 'c1', role: 'ai', tabId: 'char-main', name: '陈渊' },
      { cardId: 'c2', role: 'ai', tabId: 'char-secondary', name: '洛清欢' },
    ],
    scene: { place: '青岚宗', time: '夜晚', present: ['陈渊', '洛清欢'], description: '夜风微凉' },
    messages: [],
    model: { providerId: '' }, params: {}, createdAt: 1, updatedAt: 1,
  }
  const sysPicked = await buildPlotSystem(sess, DEFAULT_TAVERN_SETTINGS, 32000, { speakNextId: 'c2' })
  ok('buildPlotSystem 命中 speakNextId 时注入本轮点名', sysPicked.system.includes('请优先由「洛清欢」回应这一轮'))

  const sysMuted = await buildPlotSystem({ ...sess, muted: ['c2'] }, DEFAULT_TAVERN_SETTINGS, 32000, { speakNextId: 'c2' })
  ok('buildPlotSystem 被静音角色忽略点名', !sysMuted.system.includes('【本轮点名】'))
  ok('buildPlotSystem 透传 worldHits 数组', Array.isArray(sysPicked.worldHits))
}

// ---------- 10. 酒馆规划批 2：批量切灯与长程记忆召回来源探测 ----------
{
  const wBase: WorldSetting = {
    ...EMPTY_WORLD_SETTING,
    sections: [
      { id: 's1', title: '有词条', body: '内容1', keys: ['青岚宗'] },
      { id: 's2', title: '无词条', body: '内容2' },
    ],
  }
  const wAllOn = batchSetWorldSectionStates(wBase, 'all-on')
  const wKeysHit = batchSetWorldSectionStates(wBase, 'keys-hit')
  const wAllOff = batchSetWorldSectionStates(wBase, 'all-off')
  ok('batchSetWorldSectionStates 支持 all-on / keys-hit / all-off 且不可变',
    wBase.sections[0].state === undefined
    && wAllOn.sections.every(s => s.state === 'on')
    && wKeysHit.sections[0].state === 'hit' && wKeysHit.sections[1].state === 'on'
    && wAllOff.sections.every(s => s.state === 'off'))

  const freeSess: FreeSession = {
    id: 'fs1',
    title: '长程记忆测试',
    charIds: ['c1'],
    messages: Array.from({ length: 16 }, (_, idx) => ({
      id: `fm${idx}`,
      role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `这是第${idx + 1}条测试消息，关于青铜剑阵的秘密`,
      at: 100 + idx,
    })),
    model: { providerId: '' },
    params: {},
    vars: { values: {}, turnSeq: 0, log: [] },
    lastActiveAt: 1,
    createdAt: 1,
    updatedAt: 1,
  }

  const offRes = await inspectFreeRecall({
    session: freeSess,
    deps: { capability: async () => ({ mode: 'off', label: '关闭', byAcp: false, reason: 'disabled' }) },
  })
  ok('inspectFreeRecall off 模式返回空命中', offRes.mode === 'off' && offRes.hits.length === 0 && offRes.block === '')

  const kwRes = await inspectFreeRecall({
    session: freeSess,
    deps: {
      capability: async () => ({ mode: 'keyword', label: '词面', byAcp: true, reason: 'acp' }),
      keywordRecall: async () => [
        { chunkId: 'k1', kind: 'tavern', refId: 'fs1', chunkIdx: 0, title: '早先对话', text: '早年提到青铜剑阵的真实来历与机关密道。', score: 0.9, secret: false },
        { chunkId: 'k2', kind: 'tavern', refId: 'fs1', chunkIdx: 1, title: '近期重复', text: '这是第16条测试消息，关于青铜剑阵的秘密', score: 0.8, secret: false },
      ],
    },
  })
  ok('inspectFreeRecall keyword 模式返回来源片段并剔除近期重复',
    kwRes.mode === 'keyword' && kwRes.hits.length === 1 && kwRes.hits[0].title === '早先对话' && kwRes.block.includes('早年提到青铜剑阵'),
    JSON.stringify(kwRes))
}

// ---------- 12. 主题化长文本悬停详情浮层 ----------
{
  const shortRes = resolveHoverDetailContent('短文本', '', false)
  ok('短文本且无提示时不弹出悬停详情', !shortRes.show && shortRes.body === '' && shortRes.hint === '')

  const truncRes = resolveHoverDetailContent('  一段很长很长的角色经历描述  ', '', true)
  ok('被裁切的长文本弹出详情并保留裁剪后正文',
    truncRes.show && truncRes.body === '一段很长很长的角色经历描述' && truncRes.hint === '')

  const hintOnlyRes = resolveHoverDetailContent('A001', '编号与同表其它行重复', false)
  ok('未裁切但带错误提示时只显示提示而不重复正文',
    hintOnlyRes.show && hintOnlyRes.body === '' && hintOnlyRes.hint === '编号与同表其它行重复')

  const above = computeHoverDetailPos(
    { left: 100, top: 200, bottom: 240 },
    { width: 220, height: 80 },
    { width: 1200, height: 800 },
    1,
  )
  ok('悬停浮层默认摆在元素上方 6px', above.left === 100 && above.top === 114 && above.maxWidth === 560, JSON.stringify(above))

  const flipped = computeHoverDetailPos(
    { left: 1100, top: 30, bottom: 70 },
    { width: 220, height: 80 },
    { width: 1200, height: 800 },
    1,
  )
  ok('上方空间不足时自动翻到下方并夹住右边界',
    flipped.top === 76 && flipped.left === 1200 - 220 - 8,
    JSON.stringify(flipped))

  const zoomed = computeHoverDetailPos(
    { left: 250, top: 375, bottom: 425 },
    { width: 200, height: 60 },
    { width: 1250, height: 1000 },
    1.25,
  )
  ok('界面缩放下将视觉像素折回未缩放 CSS 坐标系',
    zoomed.left === 200 && zoomed.top === 300 - 60 - 6 && zoomed.maxWidth === 560,
    JSON.stringify(zoomed))
}

console.log(`\nSUMMARY pass=${pass} fail=${fail}`)
if (fail > 0) process.exit(1)
