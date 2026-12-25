// ============ 4.1.0 合集项目：形态规则 / 篇目归属纯函数 ============
//
// 钉住：
//  ① 合集可见性：散文·诗歌只留基础功能页签；短篇多出按篇设定页签；表单类与重型模块不出现；
//  ② 普通项目（ctx.collection 缺省）可见性一字不变；
//  ③ 归属纯函数：严格相等、空篇目 = 空结果、未归属 / 失效归属 ≠ 公共；
//  ④ `withPieceScope` / `stripPieceScope` 不产生空壳键，不修改原对象；
//  ⑤ 合集预设：projectType=custom + collection 标记 + features 覆盖基础页签。
import {
  PROJECT_PRESETS, collectionProjectSpec, collectionMetaOf,
  matchesProjectCatalogFilter, projectShapeKeyOf, projectShapeLabelOf, collectionShortLabelOf,
} from '../src/lib/app/projectPresets'
import { tabVisible, LOCKED_IDS } from '../src/lib/schema'
import {
  COLLECTION_BASE_TABS, COLLECTION_STORY_TABS, collectionAllowsTab, collectionHasPieceSettings, collectionTabsFor,
} from '../src/lib/collection/rules'
import {
  PIECE_SCOPE_KEY, pieceScopeOf, rowInPiece, withPieceScope, stripPieceScope, filterRowsInPiece,
  classifyRowScope, hasPieceScope, scopeForCollection,
} from '../src/lib/collection/scope'
import {
  PIECE_STATUSES, applyProfileToVolume, parseTagInput, parseTargetWords, profileFormOf, profileSummaryOf,
} from '../src/lib/collection/pieceProfile'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

// ---------- 1. 合集可见性规则 ----------
{
  const essayBase = ['editor', 'dashboard', 'model-settings', 'task-center', 'guide', 'about', 'inspire-tools', 'material-library', 'check-tools', 'community']
  ok('散文合集保留全部基础功能页签', essayBase.every(id => collectionAllowsTab(id, 'essay')))
  ok('散文合集不显示任何设定/关系/大纲页签',
    ['char-main', 'relations', 'nations', 'chapter-master', 'chapter-outline', 'misc-settings', 'foreshadow', 'master', 'worldbase', 'power', 'politics']
      .every(id => !collectionAllowsTab(id, 'essay')))
  ok('短篇合集显示按篇绑定设定页签',
    ['char-main', 'char-secondary', 'char-npc', 'relations', 'nations', 'geography', 'races', 'items', 'history', 'terms', 'misc-settings', 'chapter-outline', 'chapter-master']
      .every(id => collectionAllowsTab(id, 'short-story')))
  ok('短篇合集不显示表单类与重型模块',
    ['positioning', 'worldbase', 'power', 'master', 'style', 'politics', 'economy', 'belief', 'justice',
      'tavern-control', 'tavern-run', 'tavern-plot', 'creative-writing', 'bookbreak', 'worlds', 'geography-map', 'plot-canvas', 'char-bio', 'trajectory', 'ideas', 'feedback']
      .every(id => !collectionAllowsTab(id, 'short-story')))
  ok('基础页签与 LOCKED_IDS 一致（防新增 locked 项漏进合集）',
    LOCKED_IDS.every(id => COLLECTION_BASE_TABS.includes(id)) && COLLECTION_BASE_TABS.every(id => LOCKED_IDS.includes(id)))
  ok('collectionTabsFor(essay) 只含基础页签', collectionTabsFor('essay').every(id => COLLECTION_BASE_TABS.includes(id)))
  ok('collectionTabsFor(short-story) 含基础+设定页签',
    [...COLLECTION_BASE_TABS, ...COLLECTION_STORY_TABS].every(id => collectionTabsFor('short-story').includes(id)))
  ok('只有短篇合集启用按篇绑定设定', collectionHasPieceSettings('short-story') && !collectionHasPieceSettings('essay') && !collectionHasPieceSettings(undefined))
}

// ---------- 2. tabVisible：合集按形态过滤，普通项目不变 ----------
{
  const essay = { type: 'custom' as const, features: [], collection: 'essay' as const }
  const story = { type: 'custom' as const, features: [], collection: 'short-story' as const }
  for (const id of ['dashboard', 'model-settings', 'guide', 'about', 'community', 'inspire-tools', 'material-library', 'check-tools', 'task-center']) {
    ok(`散文合集可见基础页签 ${id}`, tabVisible(id, essay))
    ok(`短篇合集可见基础页签 ${id}`, tabVisible(id, story))
  }
  ok('散文合集隐藏角色卡/设定表', !tabVisible('char-main', essay) && !tabVisible('nations', essay) && !tabVisible('chapter-outline', essay))
  ok('短篇合集可见角色卡/设定表/细纲', tabVisible('char-main', story) && tabVisible('nations', story) && tabVisible('chapter-outline', story))
  ok('短篇合集隐藏表单类（世界设定/总纲/力量体系）', !tabVisible('worldbase', story) && !tabVisible('master', story) && !tabVisible('power', story))
  ok('短篇合集隐藏重型模块（酒馆/跑团）', !tabVisible('tavern-run', story) && !tabVisible('tavern-plot', story))
  ok('散文合集隐藏卷台账子页签', !tabVisible('chapter-vol-v1', essay))
  // 普通项目：完整项目全可见、自定义按 features（与改造前一致）
  const full = { type: 'full' as const, features: [] }
  ok('普通完整项目仍全部可见', tabVisible('char-main', full) && tabVisible('worldbase', full) && tabVisible('tavern-run', full) && tabVisible('positioning', full))
  const custom = { type: 'custom' as const, features: ['char-main', 'relations'] }
  ok('普通自定义项目仍按 features 过滤', tabVisible('char-main', custom) && !tabVisible('nations', custom) && tabVisible('dashboard', custom))
}

// ---------- 3. 归属纯函数：无公共层 ----------
{
  const A = 'vol-a', B = 'vol-b'
  const rowA: Record<string, string> = { 名称: '甲角色', [PIECE_SCOPE_KEY]: A }
  const rowB: Record<string, string> = { 名称: '乙角色', [PIECE_SCOPE_KEY]: B }
  const orphan: Record<string, string> = { 名称: '无归角色', [PIECE_SCOPE_KEY]: 'deleted-vol' }
  const missing: Record<string, string> = { 名称: '旧数据角色' }
  ok('归属读取：非字符串/缺省 → 空串', pieceScopeOf(missing) === '' && pieceScopeOf({ [PIECE_SCOPE_KEY]: '' } as Record<string, string>) === '')
  ok('严格按篇：甲角色只属于甲篇', rowInPiece(rowA, A) && !rowInPiece(rowA, B))
  ok('乙角色不进甲篇', !rowInPiece(rowB, A))
  ok('空篇目 id 恒不匹配（不当作全部/公共）', !rowInPiece(rowA, '') && !rowInPiece(rowA, '   '))
  ok('缺省归属不被任何篇目看到', !rowInPiece(missing, A) && !rowInPiece(missing, B))
  const wrapped = [rowA, rowB, orphan, missing].map(data => ({ data }))
  ok('失效归属不被任何篇目看到', filterRowsInPiece(wrapped, A).length === 1)
  ok('filterRowsInPiece 精确匹配', JSON.stringify(filterRowsInPiece(wrapped, A)) === JSON.stringify([{ data: rowA }]))
  ok('filterRowsInPiece 空篇目 → 空数组', filterRowsInPiece(wrapped, '').length === 0 && filterRowsInPiece(wrapped, undefined).length === 0)

  const src: Record<string, string> = { 名称: 'x' }
  const stamped = withPieceScope(src, A)
  ok('withPieceScope 写入保留原字段且不改原对象', stamped[PIECE_SCOPE_KEY] === A && stamped.名称 === 'x' && !(PIECE_SCOPE_KEY in src))
  ok('withPieceScope 空篇目清除归属（不产生空壳键）', !(PIECE_SCOPE_KEY in withPieceScope(stamped, '')))
  ok('stripPieceScope 去掉内部键', !(PIECE_SCOPE_KEY in stripPieceScope(stamped)) && stripPieceScope(stamped).名称 === 'x')
  ok('hasPieceScope 识别归属', hasPieceScope(rowA) && !hasPieceScope(missing))
  const valid = new Set([A, B])
  ok('classifyRowScope：有效=piece', classifyRowScope(rowA, valid).kind === 'piece')
  ok('classifyRowScope：失效=orphan（≠公共）', classifyRowScope(orphan, valid).kind === 'orphan')
  ok('classifyRowScope：缺省=unassigned', classifyRowScope(missing, valid).kind === 'unassigned')
  ok('scopeForCollection：仅 short-story 生效', scopeForCollection('short-story', A) === A && scopeForCollection('essay', A) === '' && scopeForCollection(undefined, A) === '')
}

// ---------- 4. 合集预设 ----------
{
  ok('集合预设不污染既有三档预设', PROJECT_PRESETS.length === 3)
  const essay = collectionProjectSpec('essay')
  const story = collectionProjectSpec('short-story')
  ok('散文预设：custom + collection=essay', essay.projectType === 'custom' && essay.collection.kind === 'essay' && essay.collection.version === 1)
  ok('短篇预设：custom + collection=short-story', story.projectType === 'custom' && story.collection.kind === 'short-story')
  ok('预设 features 含全部基础页签', [...COLLECTION_BASE_TABS].every(id => essay.features.includes(id) && story.features.includes(id)))
  ok('短篇预设 features 含角色/设定页签', ['char-main', 'relations', 'nations'].every(id => story.features.includes(id)))
  ok('散文预设 features 不含设定页签', !essay.features.some(id => COLLECTION_STORY_TABS.includes(id)))
  ok('collectionMetaOf 版本为 1', collectionMetaOf('essay').version === 1 && collectionMetaOf('short-story').kind === 'short-story')
}

// ---------- 4b. 项目中心四档筛选与形态展示 ----------
{
  const projFull = { projectType: 'full' as const }
  const projCustom = { projectType: 'custom' as const }
  const projStory = { projectType: 'custom' as const, collection: collectionMetaOf('short-story') }
  const projEssay = { projectType: 'custom' as const, collection: collectionMetaOf('essay') }
  ok('形态键：完整 / 自定义 / 短篇合集 / 散文合集',
    [projFull, projCustom, projStory, projEssay].map(projectShapeKeyOf).join(',') === 'full,custom,short-story,essay')
  ok('合集筛选独立一档：只匹配带 collection 的项目',
    matchesProjectCatalogFilter(projStory, 'collection') && matchesProjectCatalogFilter(projEssay, 'collection')
    && !matchesProjectCatalogFilter(projCustom, 'collection') && !matchesProjectCatalogFilter(projFull, 'collection'))
  ok('自定义筛选不再混入合集',
    matchesProjectCatalogFilter(projCustom, 'custom')
    && !matchesProjectCatalogFilter(projStory, 'custom') && !matchesProjectCatalogFilter(projEssay, 'custom'))
  ok('完整筛选仍只匹配完整项目',
    matchesProjectCatalogFilter(projFull, 'full')
    && !matchesProjectCatalogFilter(projCustom, 'full') && !matchesProjectCatalogFilter(projStory, 'full'))
  ok('全部筛选放行所有形态', [projFull, projCustom, projStory, projEssay].every(p => matchesProjectCatalogFilter(p, 'all')))
  ok('详情/分组形态标签',
    projectShapeLabelOf(projFull) === '完整项目' && projectShapeLabelOf(projCustom) === '自定义项目'
    && projectShapeLabelOf(projStory) === '短篇小说合集' && projectShapeLabelOf(projEssay) === '散文·诗歌合集')
  ok('列表行/项目头合集简称',
    collectionShortLabelOf('short-story') === '短篇合集' && collectionShortLabelOf('essay') === '散文合集' && collectionShortLabelOf(null) === '')
}

// ---------- 5. 篇目档案纯函数 ----------
{
  const base = { id: 'v1', projectId: 'p1', order: 0, title: '春夜', description: '', createdAt: 1 }
  const form = { status: '草稿', targetWords: '3000', tags: '童年，江南、 童年; 成长', notes: '  投稿散文选  ' }
  const next = applyProfileToVolume(base, form)
  ok('篇目档案保存状态/目标/标签/备注', next.pieceStatus === '草稿' && next.targetWords === 3000 && JSON.stringify(next.tags) === JSON.stringify(['童年', '江南', '成长']) && next.pieceNotes === '投稿散文选')
  ok('篇目档案不改原对象', !('pieceStatus' in base))
  const cleared = applyProfileToVolume(next, { status: '', targetWords: '', tags: '', notes: '  ' })
  ok('篇目档案清空后不保留空壳键', !('pieceStatus' in cleared) && !('targetWords' in cleared) && !('tags' in cleared) && !('pieceNotes' in cleared))
  ok('篇目档案拒绝非法状态/目标字数', !('pieceStatus' in applyProfileToVolume(base, { ...form, status: '乱填' })) && !('targetWords' in applyProfileToVolume(base, { ...form, targetWords: '-5' })))
  ok('标签分隔与去重', JSON.stringify(parseTagInput('a,b，a、c')) === JSON.stringify(['a', 'b', 'c']))
  ok('目标字数解析', parseTargetWords('') === undefined && parseTargetWords('0') === undefined && parseTargetWords('1200') === 1200)
  ok('档案表单回填', profileFormOf(next).status === '草稿' && profileFormOf(next).targetWords === '3000' && profileFormOf(next).tags.includes('童年'))
  ok('档案摘要只含已填字段', profileSummaryOf(next, 1200).includes('状态：草稿') && profileSummaryOf(next, 1200).includes('1,200 / 目标 3,000') && profileSummaryOf(next, 1200).includes('标签：童年、江南、成长'))
  ok('状态枚举完整', JSON.stringify(PIECE_STATUSES) === JSON.stringify(['构思', '草稿', '修改', '完稿', '已发布']))
}

console.log(`\n—— collectionRules 用例结束：${pass} 通过 / ${fail} 失败`)
if (fail > 0) process.exit(1)
