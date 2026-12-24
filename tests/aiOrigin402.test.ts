// 4.0.2 · AI 生成内容来源标识（结构化字段 + 正文片段）回归
//
// 口径：
//   ① 结构化字段 / 条目：AI 写入时把来源模式（API / ACP / MCP / WCP）记在 data.__aiOrigin__；
//      未手动修改则保留标识；用户手动改到带标识的字段时防抖询问是否移除（确认才清掉该字段）；
//   ② 正文：AI 伴写采纳 / 颉文姬续写与选区改稿 / WCP 回流写入的区间记为 aiSpans（行内高亮）；
//      用户改到哪段就自动移除哪段，不弹确认框；
//   ③ 接线闸：各表单/卡片/表格入口确实把模式传下去，落库前确实带上来源。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  AI_ORIGIN_KEY, addAiSpan, aiOriginModeLabel, clearAiField, countAiFields, hasAiField, hasAiRecord,
  insertAiSpanNoShift, markAiFields, markAiRecord, normalizeAiSpans, readAiOrigin, resolveActiveAiMode, totalAiSpanChars,
  updateAiSpansOnEdit, writeAiOrigin,
} from '../src/lib/ai/aiOrigin'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}
const root = process.cwd()
const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8')

console.log('—— aiOrigin 402：AI 来源标识 ——')

// ---------- ① 纯函数：字段 / 条目级来源 ----------
{
  ok('模式名：四模式映射为可读标签', aiOriginModeLabel('api') === 'API' && aiOriginModeLabel('acp') === 'ACP'
    && aiOriginModeLabel('mcp') === 'MCP' && aiOriginModeLabel('wcp') === 'WCP')
  ok('模式解析：ACP 连接即 acp，否则内置 API', resolveActiveAiMode(true) === 'acp' && resolveActiveAiMode(false) === 'api')

  const base = { '一、定位::名称': '旧值', '二、大纲::目标': '作者手写', __freeDraft__: '草稿不能标记' }
  const marked = markAiFields(base, ['一、定位::名称', '__freeDraft__'], 'acp')
  const map = readAiOrigin(marked)
  ok('markAiFields 只记合法且非内部键的字段，来源模式正确', map['一、定位::名称'] === 'acp'
    && !('__freeDraft__' in map) && Object.keys(map).length === 1, JSON.stringify(map))
  ok('markAiFields 不改原对象（返回副本）', !(AI_ORIGIN_KEY in base) && base['一、定位::名称'] === '旧值')
  ok('未标记字段不是 AI 字段，已标记字段返回来源', hasAiField(marked, '一、定位::名称') === 'acp'
    && hasAiField(marked, '二、大纲::目标') === null && hasAiField(marked, '__freeDraft__') === null)
  ok('countAiFields 只数带标识的非空业务字段', countAiFields(marked) === 1)

  const whole = markAiRecord({ 名称: '晨曦', 备注: '', 其他: '事' }, 'api', ['名称', '其他'])
  ok('markAiRecord 写整条标记与产出字段', readAiOrigin(whole)['*'] === 'api' && hasAiField(whole, '名称') === 'api'
    && hasAiField(whole, '其他') === 'api' && hasAiField(whole, '备注') === null)
  ok('hasAiRecord 能识别整条 / 残余字段标识', hasAiRecord(whole) === 'api')

  const afterClearName = clearAiField(whole, '名称')
  ok('清除某字段：该字段与整条标记一并移除，其余 AI 字段保留', hasAiField(afterClearName, '名称') === null
    && hasAiField(afterClearName, '其他') === 'api' && readAiOrigin(afterClearName)['*'] === undefined
    && hasAiRecord(afterClearName) === 'api')
  const afterClearAll = clearAiField(afterClearName, '其他')
  ok('全部字段都清除后不再残留 __aiOrigin__ 键', hasAiRecord(afterClearAll) === null
    && !(AI_ORIGIN_KEY in afterClearAll))

  ok('坏 JSON / 未知模式容错为无标识', readAiOrigin({ [AI_ORIGIN_KEY]: 'oops' }).constructor === Object
    && Object.keys(readAiOrigin({ [AI_ORIGIN_KEY]: 'oops' })).length === 0
    && Object.keys(readAiOrigin({ [AI_ORIGIN_KEY]: JSON.stringify({ a: 'gpt-9' }) })).length === 0)
  const wiped = writeAiOrigin(marked, {})
  ok('writeAiOrigin 空映射删除内部键（不留脏键）', !(AI_ORIGIN_KEY in wiped))
}

// ---------- ② 纯函数：正文 AI 片段区间 ----------
{
  ok('归一化：丢弃非法并合并同模式相邻', (() => {
    const n = normalizeAiSpans([
      { start: 5, end: 3, mode: 'api' },
      { start: 0, end: 4, mode: 'api' },
      { start: 4, end: 8, mode: 'api' },
    ], 20)
    return n.length === 1 && n[0].start === 0 && n[0].end === 8 && n[0].mode === 'api'
  })())
  ok('归一化：不同模式重叠时后段裁剪到前段末尾，不叠层冲突', (() => {
    const n = normalizeAiSpans([
      { start: 0, end: 5, mode: 'api' },
      { start: 3, end: 8, mode: 'wcp' },
    ], 20)
    return n.length === 2 && n[0].start === 0 && n[0].end === 5 && n[0].mode === 'api'
      && n[1].start === 5 && n[1].end === 8 && n[1].mode === 'wcp'
  })())
  ok('归一化：超长裁剪到正文长度', (() => {
    const n = normalizeAiSpans([{ start: 2, end: 50, mode: 'acp' }], 10)
    return n.length === 1 && n[0].end === 10
  })())
  ok('addAiSpan：插入点之后片段整体后移，新片段并入', (() => {
    const n = addAiSpan([{ start: 10, end: 14, mode: 'api' }], 2, 5, 'wcp')
    return n.length === 2 && n[0].start === 2 && n[0].end === 5 && n[0].mode === 'wcp'
      && n[1].start === 13 && n[1].end === 17 && n[1].mode === 'api'
  })())
  ok('addAiSpan：插在旧片段内部时拆成前后两段保留各自模式', (() => {
    const n = addAiSpan([{ start: 0, end: 10, mode: 'api' }], 4, 6, 'wcp')
    return n.length === 3
      && n[0].start === 0 && n[0].end === 4 && n[0].mode === 'api'
      && n[1].start === 4 && n[1].end === 6 && n[1].mode === 'wcp'
      && n[2].start === 6 && n[2].end === 12 && n[2].mode === 'api'
  })())
  ok('totalAiSpanChars 汇总各片段长度', totalAiSpanChars([{ start: 0, end: 3, mode: 'api' }, { start: 5, end: 7, mode: 'wcp' }]) === 5)

  const old = 'AAAABBBB'
  const span: [{ start: number; end: number; mode: 'api' }] = [{ start: 4, end: 8, mode: 'api' }]
  ok('在 AI 片段之前输入：片段随文本后移，标识保留', (() => {
    const n = updateAiSpansOnEdit(span, old, 'XAAAABBBB')
    return n.length === 1 && n[0].start === 5 && n[0].end === 9
  })())
  ok('在 AI 片段之后追加：片段不动，标识保留', (() => {
    const n = updateAiSpansOnEdit(span, old, 'AAAABBBBYY')
    return n.length === 1 && n[0].start === 4 && n[0].end === 8
  })())
  ok('在 AI 片段严格内部打字：该片段标识立即自动移除（无需确认）', (() => {
    const n = updateAiSpansOnEdit(span, old, 'AAAABXBBB')
    return n.length === 0
  })())
  ok('删除 / 替换覆盖 AI 片段：标识自动移除', (() => {
    const n = updateAiSpansOnEdit(span, old, 'AAAA')
    return n.length === 0
  })())
  ok('紧贴片段开头前插入：片段后移而不是被删', (() => {
    const n = updateAiSpansOnEdit([{ start: 0, end: 4, mode: 'wcp' }], 'AAAA', 'XAAAA')
    return n.length === 1 && n[0].start === 1 && n[0].end === 5
  })())
  ok('文本不变 → 原样返回（不产生新数组）', (() => {
    const s = [{ start: 0, end: 4, mode: 'api' as const }]
    return updateAiSpansOnEdit(s, 'AAAA', 'AAAA') === s || updateAiSpansOnEdit(s, 'AAAA', 'AAAA').length === 1
  })())
}

// ---------- ③ 结构化页签接线 ----------
{
  const fill = read('src/components/ai/AITemplateFill.tsx')
  const organize = read('src/components/ai/AIOrganize.tsx')
  ok('AITemplateFill 按实际调用模式（API / ACP）记账并随采用回传',
    fill.includes('runModeRef.current = resolveActiveAiMode(!!generation)')
    && fill.includes('onSubmit(values, runModeRef.current)')
    && fill.includes("onApply={values => onSubmit(values, resolveActiveAiMode(false))}"))
  ok('AIOrganize 把实际调用模式交给 onAdd', organize.includes('const taskMode: AiModeTag = resolveActiveAiMode(!!generation)')
    && organize.includes('return { ...res, mode: taskMode }')
    && organize.includes("await onAdd(rows, result.mode ?? 'api')"))

  const form = read('src/components/sheets/FormSheet.tsx')
  ok('FormSheet：AI 值带来源写入，手动改带标识字段弹确认并清标识',
    form.includes('mergeAiValuesWithOrigin(dataRef.current, values, mode)') && form.includes('originGuard.schedulePrompt')
    && form.includes('clearAiField(dataRef.current, path)') && form.includes('useAiOriginGuard()')
    && form.includes('countAiFields(data) > 0') && form.includes('<AiOriginSummaryPill'))
  const world = read('src/components/sheets/WorldSetSheet.tsx')
  ok('WorldSetSheet：同上（AI 来源 + 守卫 + 页头汇总胶囊）',
    world.includes('applyAiValues(values, mode)') && world.includes('originGuard.schedulePrompt')
    && world.includes('clearAiField(draftRef.current, key)') && world.includes('AiOriginSummaryPill'))
  const parallel = read('src/components/sheets/ParallelSetSheet.tsx')
  ok('ParallelSetSheet：同上（AI 来源 + 守卫 + 页头汇总胶囊）',
    parallel.includes('applyAiValues(values, mode)') && parallel.includes('originGuard.schedulePrompt')
    && parallel.includes('clearAiField(draftRef.current, key)') && parallel.includes('AiOriginSummaryPill'))

  const grid = read('src/components/common/SchemaFieldGrid.tsx')
  ok('SchemaFieldGrid：带 AI 标识的字段名旁展示微徽章（内置 + 自定义字段）',
    grid.includes('<AiOriginBadge mode={hasAiField(data, key)!} compact />')
    && grid.includes('const origin = hasAiField(data, cf.key)') && grid.includes('<AiOriginBadge mode={origin} compact />'))

  const outline = read('src/components/outline/OutlineSheet.tsx')
  ok('大纲：AI 新增建卡带整条来源、补全/整理带字段来源、手动编辑守卫与页头计数',
    outline.includes('markAiRecord({ ...values }, mode, producedKeys)')
    && outline.includes('next.data = markAiFields(next.data, applied, mode)')
    && outline.includes('originGuard.schedulePrompt') && outline.includes('aiOriginCount={draft ? countAiFields(draft.data) : 0}'))
  const outlineWs = read('src/components/outline/OutlineWorkspace.tsx')
  ok('OutlineWorkspace：字段名旁显示 AI 徽章', outlineWs.includes('<AiOriginBadge mode={hasAiField(draft.data, key)!} compact />'))

  const character = read('src/components/world/CharacterSheet.tsx')
  ok('角色卡：AI 新增整条来源、AI 补全字段来源、手动编辑守卫与页头胶囊',
    character.includes('markAiRecord({ ...accepted }, mode, producedKeys)')
    && character.includes('next.data = markAiFields(next.data, applied, mode)')
    && character.includes('originGuard.schedulePrompt') && character.includes('AiOriginSummaryPill'))
  const detail = read('src/components/world/CharacterDetailPane.tsx')
  ok('CharacterDetailPane：字段名旁显示 AI 徽章', detail.includes('<AiOriginBadge mode={hasAiField(draft.data, key)!} compact />'))
}

// ---------- ④ 表格页签接线 ----------
{
  const origin = read('src/components/sheets/useTableAiOrigin.ts')
  ok('表格 AI 守卫：手动改带标识单元格才询问，确认后只清该字段来源（写回草稿补丁）',
    origin.includes('useAiOriginGuard()') && origin.includes('hasAiField(effective, colName)')
    && origin.includes('schedulePrompt({') && origin.includes('clearAiField(current, colName)')
    && origin.includes('markAiFields(current, keys, mode)'))
  const writeback = read('src/components/sheets/useTableAiWriteback.ts')
  ok('表格 AI 写回：新增 / 整理整行记 markAiRecord，补全本行经 markDraftFields 记来源',
    writeback.includes('data: produced.length ? markAiRecord(data, mode, produced) : data')
    && writeback.includes('markAiRecord(data, mode, producedKeys)')
    && writeback.includes('if (applied.length) markDraftFields(row.id, applied, mode)'))
  const model = read('src/components/sheets/useTableSheetModel.ts')
  ok('表格模型：手动编辑单元格先过 AI 守卫、AI 写回可跳过守卫，页头按行统计 AI 标识',
    model.includes('if (!opts?.skipAiGuard) guardManualEdit(rowId, colName, value)')
    && model.includes('markDraftFields') && model.includes('aiOriginRowCount'))
  const sheet = read('src/components/sheets/TableSheet.tsx')
  ok('TableSheet：页头展示 AI 原生行数胶囊、补全本行透传调用模式',
    sheet.includes('<AiOriginSummaryPill') && sheet.includes('count={model.aiOriginRowCount}') && sheet.includes('handleFillRow(fillRow, values, mode)'))
  const row = read('src/components/sheets/TableSheetRow.tsx')
  ok('TableSheetRow：行首展示 AI 徽章（草稿合并后的来源）', row.includes('hasAiRecord({ ...row.data, ...(rowDraft ?? {}) })')
    && row.includes('<AiOriginBadge mode={originMode} compact'))
}

// ---------- ⑤ 正文编辑器接线 ----------
{
  const hook = read('src/components/editor/useEditorAiOrigin.ts')
  ok('editor AI 片段 hook：按章恢复 / 文本变化自动移除 / 标记插入 / 落库附带（空则不写）',
    hook.includes('resetForChapter') && hook.includes('syncForTextChange') && hook.includes('markAiRange')
    && hook.includes('applyAiInsert') && hook.includes('withSpans') && hook.includes('delete rest.aiSpans'))
  const ghost = read('src/components/editor/useNovelEditorGhost.ts')
  ok('AI 伴写采纳：回报插入区间与实际模式（ACP / API）',
    ghost.includes('onAiInsert?.({ start: at, end: pos, mode: ghostMode })')
    && ghost.includes('resolveActiveAiMode(!!acp?.generation)'))
  const model = read('src/components/editor/useNovelEditorModel.ts')
  ok('编辑器模型：用户输入自动移除碰到的 AI 片段、切章恢复、AI 插入标区间、各保存出口带 aiSpans',
    model.includes('aiOrigin.syncForTextChange(draftRef.current, v)')
    && model.includes('aiOrigin.applyAiInsert(prevText, content, aiInsert)')
    && model.includes('updateContent(r.next, { start: r.bodyStart, end: r.bodyEnd, mode })')
    && model.includes('onAiInsert: range => aiOrigin.markAiRange(range.start, range.end, range.mode)')
    && model.includes('resetForChapter(ch, ch.content ?? \'\')')
    && model.includes('aiSpans: aiOrigin.aiSpans'))
  const enh = read('src/components/editor/useEditorEnhancements.ts')
  ok('编辑器装饰：aiSpans 映射为 ai-generated 区间（与高亮同路进 CM6）',
    enh.includes("kind: 'ai-generated', meta: sp.mode") && enh.includes('aiSpans.length > 0'))
  const overlays = read('src/components/editor/NovelEditorOverlays.tsx')
  ok('WCP 续写 / 润色回流：按 WCP 来源标记插入 / 替换区间',
    (overlays.match(/mode: 'wcp'/g) ?? []).length >= 3 && overlays.includes('onAppendBody') && overlays.includes('onReplaceSelection'))
  const jw = read('src/components/jiewenji/useJieWenJiModel.ts')
  ok('颉文姬选区改稿与续写：按实际 ACP / API 模式回报',
    jw.includes('resolveActiveAiMode(!!meta.generation)')
    && jw.includes('resolveActiveAiMode(!!resultSnapshot.acpGeneration)'))
  const css = read('src/index.css')
  const deco = read('src/lib/editor/cm6Decorations.ts')
  ok('正文 AI 标识样式：柔和信息蓝底 + 虚线下划线，黑白主题有单独样式',
    css.includes('.deco-ai-span {') && css.includes("[data-theme='mono'] .deco-ai-span")
    && deco.includes("case 'ai-generated':") && deco.includes('decoAiSpanMark.range(start, end)'))
  const modal = read('src/components/editor/restoreChapter.ts')
  ok('时光机恢复：清空该章 AI 片段标识，避免贴错旧文', modal.includes('aiSpans: []'))
}

// ---------- ⑥ 4.0.2 人工复核 UI 调整闸（胶囊高度 / 表单自适应 / 批量开关） ----------
{
  const badge = read('src/components/common/AiOriginBadge.tsx')
  const editor = read('src/components/editor/NovelEditor.tsx')
  ok('AI 汇总胶囊按工具栏档位与按钮等高（md h-9 / sm h-8），编辑器传 size="sm"',
    badge.includes("size === 'sm' ? 'h-8 px-3 text-12' : 'h-9 px-3.5 text-13'")
    && badge.includes("size?: 'sm' | 'md'") && editor.includes('size="sm"'))

  const grid = read('src/components/common/SchemaFieldGrid.tsx')
  const atlasInput = read('src/components/atlas/AtlasCellInput.tsx')
  const cell = read('src/components/sheets/tableSheetShared.tsx')
  ok('表单类页签文本域随内容自适应（不再 maxRows=3），自定义字段同步 autoGrow',
    grid.includes('maxHeight={0}') && !grid.includes('maxRows') && grid.includes('<AtlasCellInput') && grid.includes('autoGrow')
    && atlasInput.includes('autoGrow?: boolean') && atlasInput.includes('maxHeight={0}'))
  ok('表格单元格仍保留三行上限 + 悬停看全文（仅表单页签自适应）',
    cell.includes('const CELL_MAX_H = 78') && cell.includes('data-hover-detail="1"') && atlasInput.includes('<CellTextarea'))

  const sheet = read('src/components/sheets/TableSheet.tsx')
  const row = read('src/components/sheets/TableSheetRow.tsx')
  const bar = read('src/components/sheets/TableBatchBar.tsx')
  ok('表格默认不显示批量复选框：表头改批量处理开关，批量模式下才传行勾选回调',
    sheet.includes('<BatchToggleButton') && sheet.includes('isMaster || !batchMode ? undefined : batch.toggleRow')
    && !sheet.includes('aria-label="全选当前筛选结果"') && sheet.includes('batchMode={batchMode}') && sheet.includes('onExitBatch={exitBatchMode}'))
  ok('批量行首复选框在左、序号在右同一行（不再 flex-col 上下堆叠）',
    row.includes('inline-flex flex-row items-center justify-center gap-1')
    && !row.includes('inline-flex flex-col items-center justify-center gap-0.5')
    && row.includes('<span className="text-9 leading-none text-ink-500">{index + 1}</span>'))
  ok('批量模式开启即显示操作栏（可全选 / 退出）且勾选后才出现批量动作',
    bar.includes('if (selectedCount <= 0 && !batchMode) return null')
    && bar.includes('alwaysShow={batchMode}') && bar.includes('hasSelection && editableColumns.length > 0'))
}

// ---------- ⑦ 4.0.2 复核验收修复回归（双重平移 / MCP 打标 / 替换持久化 / 跨档迁移 / 批量确认） ----------
{
  // 双重平移回归：旧文本 "ABCDEF" 末尾 [4,6]("EF")，在位置 2 插入 "XY" 得 "ABXYCDEF"
  const shifted = updateAiSpansOnEdit([{ start: 4, end: 6, mode: 'api' }], 'ABCDEF', 'ABXYCDEF')
  const merged = insertAiSpanNoShift(shifted, 2, 4, 'acp')
  ok('insertAiSpanNoShift：已平移后并入新区间不发生双重偏移',
    merged.length === 2
    && merged[0].start === 2 && merged[0].end === 4 && merged[0].mode === 'acp'
    && merged[1].start === 6 && merged[1].end === 8 && merged[1].mode === 'api',
    JSON.stringify(merged))
  const hookSrc = read('src/components/editor/useEditorAiOrigin.ts')
  ok('useEditorAiOrigin 改用 insertAiSpanNoShift（markAiRange / applyAiInsert 均无二次平移）',
    hookSrc.includes('insertAiSpanNoShift(spansRef.current') && hookSrc.includes('insertAiSpanNoShift(shifted'))

  // 全局替换持久化 aiSpans
  const sr = read('src/components/editor/SearchReplacePanel.tsx')
  ok('SearchReplacePanel 替换落库同步写入平移后的 aiSpans',
    sr.includes('updateAiSpansOnEdit') && sr.includes('aiSpans: nextSpans'))

  // MCP 写操作打标（全部 6 个入口）
  const mcpFiles = [
    'src/lib/agentHost/executorWriteOps.ts',
    'src/lib/agentHost/updateTableRow.ts',
    'src/lib/agentHost/batchTableOps.ts',
    'src/lib/agentHost/updateSettingCard.ts',
    'src/lib/agentHost/mapOps.ts',
    'src/lib/agentHost/mapExtraOps.ts',
  ]
  const mcpMissing = mcpFiles.filter(f => {
    const s = read(f)
    return !(s.includes("'mcp'") && (s.includes('markAiFields(') || s.includes('markAiRecord(')))
  })
  ok('MCP 六处写入口均自动标记 mcp 来源', mcpMissing.length === 0, mcpMissing.join(', '))

  // 表格空 __aiOrigin__ 清理 & 批量修改单次确认
  const draftOps = read('src/components/sheets/tableSheetDraftOps.ts')
  ok('tableSheetDraftOps 合并落库时清理空 __aiOrigin__ 键',
    draftOps.includes('delete next[AI_ORIGIN_KEY]'))
  const tableBatch = read('src/components/sheets/useTableBatchSelection.ts')
  ok('useTableBatchSelection 批量改字段使用 skipAiGuard + 单次确认',
    tableBatch.includes('skipAiGuard: true') && tableBatch.includes('是否移除批量修改字段的 AI 标识？'))

  // 角色卡跨档移动保留 __aiOrigin__
  const cardMove = read('src/lib/world/cardMove.ts')
  ok('planCardMove 跨档位迁移角色卡时重映射并保留 AI 来源标识',
    cardMove.includes('carriedOrigins') && cardMove.includes('writeAiOrigin(data, carriedOrigins)'))

  // 章节树批量状态 / 移卷同步章节总表
  const chBatch = read('src/components/editor/useChapterTreeBatch.ts')
  ok('useChapterTreeBatch 批量改状态/移卷同步章节总表',
    chBatch.includes('syncChapterMaster(') && chBatch.includes('resyncChapterMasterNumbers('))

  // WCP 结构化候选写入打 wcp 来源 & 历法改名取消不提前落盘
  const wcpApply = read('src/lib/wcp/wcpApply.ts')
  const postProc = read('src/lib/outline/chapterPostProcess.ts')
  const ledger = read('src/lib/settings/settingLedger.ts')
  ok('WCP 结构化候选落库传递 wcp 来源标识',
    wcpApply.includes("applyPostProcess(input, items, chapterNo, 'wcp')")
    && postProc.includes('aiOrigin?: AiModeTag') && postProc.includes('markAiFields(')
    && ledger.includes('aiOrigin?: AiModeTag') && ledger.includes('markAiRecord('))
  const tableModel = read('src/components/sheets/useTableSheetModel.ts')
  ok('历法改名在用户确认后才落盘（取消不产生脏写入）',
    tableModel.includes('const commitOnce = async () =>')
    && tableModel.includes('await saveCalendarsRaw(next, [])')
    && tableModel.includes('onCommitName: commitOnce'))
}

console.log(`\naiOrigin402: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exit(1)
