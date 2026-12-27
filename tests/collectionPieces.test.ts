// ============ 4.1.0 合集项目：篇目绑定 / 删除篇目归属 / 设定隔离（IO） ============
//
// 钉住：
//  ① 合集项目落库字段（collection + custom + features）；普通项目不产生 collection；
//  ② 设定行/卡严格按篇归属：甲篇看不到乙篇，也看不到未归属行（无公共层）；
//  ③ 删篇目（deleteVolume）不删除、不改写其专属设定：变为「未归属」（orphan），不进其他篇；
//  ④ 能力：短篇可见按篇设定页签；散文只留基础页签；
//  ⑤ 源码接线守卫：核心读取路径已接按篇过滤 / 写入路径已写 __workId。
import fs from 'node:fs'
import path from 'node:path'
import * as db from '../src/lib/db'
import { __resetMockStores } from './mock-memory'
import { collectionProjectSpec } from '../src/lib/app/projectPresets'
import { tabVisible } from '../src/lib/schema'
import { filterRowsInPiece, classifyRowScope, rowInPiece, withPieceScope } from '../src/lib/collection/scope'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}
const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

async function main() {
  __resetMockStores()
  const spec = collectionProjectSpec('short-story')
  const p = await db.createProject('短篇合集', '东方修真', '一组短篇', '', spec.projectType, spec.features, spec.collection)
  db.setCurrentProject(p.id)
  ok('合集项目落库 collection / custom / features',
    p.collection?.kind === 'short-story' && p.projectType === 'custom' && (p.features ?? []).includes('char-main'))
  const plain = await db.createProject('普通长篇', '东方修真', '', '', 'full')
  ok('普通项目不带 collection（零迁移）', plain.collection === undefined && plain.id !== p.id)

  const pid = p.id
  const now = Date.now()
  const mkVol = (id: string, title: string, order: number) => ({
    id, projectId: pid, order, title, description: '', createdAt: now,
  })
  await db.saveVolume(mkVol('vol-a', '甲篇', 0))
  await db.saveVolume(mkVol('vol-b', '乙篇', 1))
  const mkCh = (id: string, volumeId: string, order: number, title: string) => ({
    id, projectId: pid, volumeId, order, title, content: title, summary: '', status: '草稿' as const,
    wordCount: 0, createdAt: now, updatedAt: now,
  })
  await db.saveChapter(mkCh('ch-a1', 'vol-a', 0, '甲一'))
  await db.saveChapter(mkCh('ch-a2', 'vol-a', 1, '甲二'))
  await db.saveChapter(mkCh('ch-b1', 'vol-b', 0, '乙一'))

  // 甲篇：角色 A、B；乙篇：角色 C；另造一条无归属（旧/导入缺归属）行
  await db.saveCardRecord({ id: 'card-a', projectId: pid, tabId: 'char-main', name: '角色A', data: { 姓名: '角色A', __workId: 'vol-a' }, order: 0 })
  await db.saveCardRecord({ id: 'card-b', projectId: pid, tabId: 'char-main', name: '角色B', data: { 姓名: '角色B', __workId: 'vol-a' }, order: 1 })
  await db.saveCardRecord({ id: 'card-c', projectId: pid, tabId: 'char-main', name: '角色C', data: { 姓名: '角色C', __workId: 'vol-b' }, order: 2 })
  await db.saveCardRecord({ id: 'card-x', projectId: pid, tabId: 'char-main', name: '无归角色', data: { 姓名: '无归角色' }, order: 3 })
  await db.saveTableRow({ id: 'row-a', projectId: pid, tabId: 'nations', data: { 编号: 'N0001', 名称: '甲国', __workId: 'vol-a' }, order: 0 })
  await db.saveTableRow({ id: 'row-b', projectId: pid, tabId: 'nations', data: { 编号: 'N0001', 名称: '乙国', __workId: 'vol-b' }, order: 1 })
  await db.saveTableRow({ id: 'row-x', projectId: pid, tabId: 'nations', data: { 编号: 'N0002', 名称: '无归国' }, order: 2 })

  // ---------- ② 严格按篇 ----------
  const allCards = await db.getCardRecordsFor(pid, 'char-main')
  const cardsA = filterRowsInPiece(allCards, 'vol-a')
  const cardsB = filterRowsInPiece(allCards, 'vol-b')
  ok('甲篇只看到 A、B（不含 C，也不含无归属）',
    cardsA.map(r => r.name).join(',') === '角色A,角色B', cardsA.map(r => r.name).join(','))
  ok('乙篇只看到 C', cardsB.map(r => r.name).join(',') === '角色C', cardsB.map(r => r.name).join(','))
  const rowsA = filterRowsInPiece(await db.getTableRowsFor(pid, 'nations'), 'vol-a')
  const rowsB = filterRowsInPiece(await db.getTableRowsFor(pid, 'nations'), 'vol-b')
  ok('甲篇只看到甲国设定', rowsA.length === 1 && rowsA[0].data['名称'] === '甲国')
  ok('乙篇只看到乙国设定', rowsB.length === 1 && rowsB[0].data['名称'] === '乙国')
  ok('无归属行不进任何篇目', filterRowsInPiece(allCards, '').length === 0 && !rowInPiece({ 名称: 'x' }, 'vol-a'))
  const valid = new Set(['vol-a', 'vol-b'])
  ok('无归属行分类为 unassigned（≠公共）', classifyRowScope(allCards.find(r => r.id === 'card-x')!.data, valid).kind === 'unassigned')

  // ---------- ③ 删篇目：设定保留且变未归属，不删除/不转公共 ----------
  await db.deleteVolume('vol-a')
  const volsAfter = await db.getAllVolumes()
  ok('删篇目后仅剩乙篇', volsAfter.length === 1 && volsAfter[0].id === 'vol-b')
  const rawCards = await db.getCardRecordsFor(pid, 'char-main')
  const rawRows = await db.getTableRowsFor(pid, 'nations')
  const aCardAfter = rawCards.find(r => r.id === 'card-a')
  const aRowAfter = rawRows.find(r => r.id === 'row-a')
  ok('甲篇角色数据仍在（不删除）', !!aCardAfter && aCardAfter.data['姓名'] === '角色A')
  ok('甲篇设定行仍在（不删除）', !!aRowAfter && aRowAfter.data['名称'] === '甲国')
  ok('删篇目后归属仍停留在原篇目 id（未改成公共/乙篇）',
    aCardAfter?.data['__workId'] === 'vol-a' && aRowAfter?.data['__workId'] === 'vol-a')
  const validAfter = new Set(volsAfter.filter(v => !v.isFree).map(v => v.id))
  ok('原甲篇设定现分类为 orphan（未归属）', classifyRowScope(aCardAfter?.data, validAfter).kind === 'orphan')
  ok('未归属设定不会出现在乙篇', filterRowsInPiece(rawCards, 'vol-b').every(r => r.name !== '角色A'))
  ok('未归属设定不会被当作乙篇资料', filterRowsInPiece(rawRows, 'vol-b').every(r => r.data['名称'] !== '甲国'))
  ok('章节随篇目删除进入回收站（非残留）', (await db.getChaptersFor(pid)).every(c => c.volumeId !== 'vol-a'))
  // ---------- ③b 未归属设定：可显式改绑 / 删除 ----------
  await db.saveCardRecord({ ...aCardAfter!, data: withPieceScope(aCardAfter!.data, 'vol-b') })
  ok('未归属角色可改绑到现存篇目', filterRowsInPiece(await db.getCardRecordsFor(pid, 'char-main'), 'vol-b').some(r => r.id === 'card-a'))
  await db.deleteTableRow('row-x')
  await db.deleteCardRecord('card-x')
  ok('未归属设定行/卡可删除',
    !(await db.getTableRowsFor(pid, 'nations')).some(r => r.id === 'row-x')
    && !(await db.getCardRecordsFor(pid, 'char-main')).some(r => r.id === 'card-x'))

  // ---------- ④ 形态可见性 ----------
  const storyCtx = { type: 'custom' as const, features: spec.features, collection: 'short-story' as const }
  ok('短篇合集可见角色/设定/台账', tabVisible('char-main', storyCtx) && tabVisible('nations', storyCtx) && tabVisible('chapter-master', storyCtx))
  ok('短篇合集不显示世界设定表单与酒馆', !tabVisible('worldbase', storyCtx) && !tabVisible('tavern-run', storyCtx))
  const essayCtx = { type: 'custom' as const, features: [], collection: 'essay' as const }
  ok('散文合集只留基础页签（无角色/设定/大纲）',
    tabVisible('dashboard', essayCtx) && tabVisible('community', essayCtx) && tabVisible('check-tools', essayCtx)
    && !tabVisible('char-main', essayCtx) && !tabVisible('nations', essayCtx) && !tabVisible('chapter-outline', essayCtx))
  const plainCtx = { type: 'full' as const, features: [] }
  ok('普通项目可见性不受影响', tabVisible('char-main', plainCtx) && tabVisible('worldbase', plainCtx) && tabVisible('tavern-run', plainCtx))

  // ---------- ⑤ 源码接线守卫 ----------
  const workspace = read('src/components/sheets/useTableRecordWorkspace.ts')
  ok('表格读取接入 filterRowsInPiece', workspace.includes('filterRowsInPiece') && workspace.includes("scopeKind === 'short-story'"))
  const tableModel = read('src/components/sheets/useTableSheetModel.ts')
  ok('表格新增行写入 __workId', tableModel.includes('data.__workId = scopedPiece'))
  const aiWrite = read('src/components/sheets/useTableAiWriteback.ts')
  ok('表格 AI 写回接入篇目守卫与 __workId', aiWrite.includes('pieceScoped') && aiWrite.includes('data.__workId = pieceId.trim()'))
  const charSheet = read('src/components/world/CharacterSheet.tsx')
  ok('角色卡读取按篇过滤且新建写归属', charSheet.includes('filterRowsInPiece') && charSheet.includes('PIECE_SCOPE_KEY'))
  const settingSearch = read('src/components/settings/SettingSearch.tsx')
  ok('设定检索只读当前篇目', settingSearch.includes('filterRowsInPiece') && settingSearch.includes("collectionKind === 'short-story'"))
  const outline = read('src/components/outline/OutlineSheet.tsx')
  ok('章节细纲卡片按篇过滤与写归属', outline.includes('filterRowsInPiece') && outline.includes('__workId'))
  const search = read('src/lib/search/search.ts')
  ok('全文检索按篇过滤文档与缓存键', search.includes('filterRowsInPiece') && search.includes('collectionPieceId'))
  const ctxSections = read('src/lib/ai/contextSections.ts')
  ok('AI 设定段按篇过滤', ctxSections.includes('applyRowScope') && ctxSections.includes('filterRowsInPiece'))
  const aiCtx = read('src/lib/ai/aiContext.ts')
  ok('AI 上下文解析篇目并声明范围', aiCtx.includes('resolveAiPieceScope') && aiCtx.includes('资料范围：仅当前篇目'))
  const hybrid = read('src/lib/semantic/hybridRecall.ts')
  ok('混合召回支持 allowRefIds 白名单', hybrid.includes('allowRefIds'))
  const scopeModule = read('src/lib/collection/scope.ts')
  ok('归属判据集中在单一模块（无公共层函数）', scopeModule.includes('PIECE_SCOPE_KEY') && !/export function .*[Ss]hared/.test(scopeModule) && !/export function .*[Pp]ublic/.test(scopeModule))
  const editorSrc = read('src/components/editor/NovelEditor.tsx')
  ok('短篇与散文·诗歌合集统一复用篇目/小节树（不再切换扁平 EssayPieceList）',
    editorSrc.includes('const isCollection = isStoryCollection || ctx.collection === \'essay\'')
    && editorSrc.includes('pieceMode={isCollection}')
    && editorSrc.includes('hideNumbers={isCollection}')
    && editorSrc.includes('collectionKind={ctx.collection ?? null}')
    && !editorSrc.includes('EssayPieceList'))
  const treeSrc = read('src/components/editor/NovelEditorChapterTree.tsx')
  ok('合集章节树篇目模式接入档案与篇目/小节文案，并区分短篇/散文说明',
    treeSrc.includes('PieceProfileDialog') && treeSrc.includes("pieceMode ? '篇目 / 小节'")
    && treeSrc.includes('新建篇目') && !treeSrc.includes('title="新建卷"')
    && treeSrc.includes('isStoryPiece') && treeSrc.includes('collectionKind={effectiveCollectionKind}'))
  const promptOpsSrc = read('src/components/editor/useEditorPromptOps.ts')
  ok('删除篇目提示区分短篇（保留未归属设定）与散文（无设定）',
    promptOpsSrc.includes("collectionKind === 'short-story'")
    && promptOpsSrc.includes('正文将移入回收站（可恢复）。'))
  const readerSrc = read('src/components/reader/ReaderModal.tsx')
  ok('散文阅读模式：单节篇目扁平显示，多节篇目展开且支持搜索小节',
    readerSrc.includes("collectionKind === 'essay' && group.chapters.length === 1")
    && readerSrc.includes("placeholder={isCollection ? '搜索篇目或小节名…' : '搜索章节或卷名…'}"))
  const switcherSrc = read('src/components/collection/CollectionPieceSwitcher.tsx')
  ok('侧栏接入未归属设定入口', switcherSrc.includes('UnassignedSettingsDialog') && switcherSrc.includes('未归属设定'))
  const unassignedSrc = read('src/components/collection/UnassignedSettingsDialog.tsx')
  ok('未归属弹窗支持改绑与删除', unassignedSrc.includes('withPieceScope') && unassignedSrc.includes('deleteTableRow') && unassignedSrc.includes('deleteCardRecord'))
  const exportDlg = read('src/components/dialogs/ExportFormatDialog.tsx')
  ok('散文导出启用同题去重', exportDlg.includes('dedupeTitleAcrossVolume') && exportDlg.includes("collectionKind === 'essay'"))
  // ---------- ④b。项目中心四档筛选与合集形态标识 / 侧栏篇目切换器优化（4.1.0 patch） ----------
  const catalogSrc = read('src/components/app/ProjectCatalogFilters.tsx')
  const hubSrc = read('src/components/app/ProjectHub.tsx')
  ok('项目中心筛选四档：全部 / 完整 / 自定义 / 合集',
    catalogSrc.includes("k: 'collection'") && catalogSrc.includes("k: 'custom'") && catalogSrc.includes("k: 'full'"))
  ok('筛选逻辑走统一形态判据（合集不再混进自定义）',
    hubSrc.includes('matchesProjectCatalogFilter') && hubSrc.includes('PROJECT_SHAPE_LABELS')
    && !hubSrc.includes("(p.projectType ?? 'full') !== filterType"))
  const detailSrc = read('src/components/app/ProjectHubDetail.tsx')
  const rowSrc = read('src/components/app/ProjectCatalogRow.tsx')
  ok('详情与列表行显示准确形态（短篇合集 / 散文合集）',
    detailSrc.includes('projectShapeKeyOf') && detailSrc.includes('PROJECT_SHAPE_LABELS')
    && rowSrc.includes('collectionShortLabelOf'))
  const sideSrc = read('src/components/app/Sidebar.tsx')
  ok('项目头带合集简称徽标并把导航传给篇目切换器',
    sideSrc.includes('collectionShortLabelOf') && sideSrc.includes('onNavigate={onNavigate}'))
  const switcherNew = read('src/components/collection/CollectionPieceSwitcher.tsx')
  ok('侧栏篇目切换器改为单行胶囊 + 下拉菜单（状态点/字数/管理入口）',
    switcherNew.includes('data-collection-piece-trigger') && switcherNew.includes('role="menu"')
    && switcherNew.includes('role="menuitemradio"') && switcherNew.includes('PIECE_STATUS_DOT')
    && switcherNew.includes('在正文编辑中管理篇目'))
  ok('切换器只在拿到最新篇目列表后校正当前篇目（防旧快照覆盖编辑器刚切换的篇目）',
    switcherNew.includes('const cur = readActivePieceId(projectId)') && switcherNew.includes('pieces.some(v => v.id === cur)'))
  ok('无篇目空态整块不渲染、未归属仅在有数据时以图标角标出现',
    switcherNew.includes('if (!hasPieces && unassignedCount === 0) return null')
    && switcherNew.includes('{unassignedCount > 0 && (') && switcherNew.includes('countUnassignedSettings'))
  const unassignedLib = read('src/lib/collection/unassigned.ts')
  ok('未归属读取抽成共用模块（弹窗与角标同源）',
    unassignedLib.includes('loadUnassignedSettings') && unassignedLib.includes('countUnassignedSettings')
    && unassignedSrc.includes('loadUnassignedSettings'))

  console.log(`\n—— collectionPieces 用例结束：${pass} 通过 / ${fail} 失败`)
  if (fail > 0) process.exit(1)
}

await main()
