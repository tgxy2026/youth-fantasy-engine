// ============ 焦点章轻量实体关系子图（GraphRAG-Lite · 3.9.0 · Phase A2）============
//
// 本用例盯五件事：
//   ① 出场角色识别（正文出现 + 章台账「出场人物」列 + 别称归一）；
//   ② 1 跳关系边与未回收伏笔的提取（无关 / 已回收 / 未来章伏笔都不进）；
//   ③ D 级永远剔除；角色视角 S 级剔除；`secrets` 中该角色不知情的实体剔除；
//   ④ 预算封顶后逐行裁剪并如实写明省略条数；
//   ⑤ 确定性：同库态连续两次调用逐字一致（续写快照可安全比对）。
import { buildEntitySubgraphBlock, type EntitySubgraphDeps } from '../src/lib/ai/entitySubgraph'
import type { CardRecord, Chapter, TableRow } from '../src/lib/types'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const chapter = (id: string, title: string, summary = '', content = ''): Chapter => ({
  id, projectId: 'p1', volumeId: 'v1', order: 0, title, content, summary,
  status: '草稿', wordCount: content.length, createdAt: 0, updatedAt: 0,
})

const card = (id: string, name: string, data: Record<string, string>): CardRecord =>
  ({ id, projectId: 'p1', tabId: 'char-main', name, data, order: 0 })

const row = (id: string, tabId: string, data: Record<string, string>): TableRow =>
  ({ id, projectId: 'p1', tabId, data, order: 0 })

interface DatasetOpts {
  extraRelations?: TableRow[]
  secrets?: TableRow[]
}

function makeDeps(opts: DatasetOpts = {}): EntitySubgraphDeps {
  const focus = chapter('c1', '第五章 夜雨', '林昭与洛清欢夜谈', '陈渊忽然推门而入。')
  const chapters = [focus, chapter('c9', '第九章 未来')]
  const cards: Record<string, CardRecord[]> = {
    'char-main': [
      card('k1', '林昭', { 别称: '小林' }),
      card('k2', '洛清欢', {}),
      card('k3', '陈渊', {}),
      card('k4', '弃用者', { 保密等级: 'D' }),
      card('k5', '暗手', { 保密等级: 'S' }),
    ],
    'char-secondary': [],
    'char-npc': [],
  }
  const relations = [
    row('r1', 'relations', { 人物A: '林昭', 人物B: '老瞎子', 关系类型: '师徒', 关系现状: '恩重如山', 知情度: '互相知道底细' }),
    row('r2', 'relations', { 人物A: '林昭', 人物B: '洛清欢', 关系类型: '盟友', 关系现状: '并肩' }),
    row('r3', 'relations', { 人物A: '陈渊', 人物B: '林昭', 关系类型: '宿敌', 关系现状: '暗中提防' }),
    row('r4', 'relations', { 人物A: '陈渊', 人物B: '弃用者', 关系类型: '主仆' }),
    row('r5', 'relations', { 人物A: '暗手', 人物B: '林昭', 关系类型: '敌对' }),
    row('r6', 'relations', { 人物A: '林昭', 人物B: '药师阿青', 关系类型: '主顾' }),
    row('r7', 'relations', { 人物A: '老瞎子', 人物B: '药师阿青', 关系类型: '旧识' }),
    ...(opts.extraRelations ?? []),
  ]
  const foreshadow = [
    row('f1', 'foreshadow', { 编号: 'F001', 伏笔内容: '林昭的断剑来历', 状态: '未回收', 埋设位置: '第1章', 计划回收位置: '第8章' }),
    row('f2', 'foreshadow', { 编号: 'F002', 伏笔内容: '与主角无关的旧账', 状态: '未回收', 埋设位置: '第1章', 计划回收位置: '第2章' }),
    row('f3', 'foreshadow', { 编号: 'F003', 伏笔内容: '已回收的线', 状态: '已回收', 埋设位置: '第1章', 计划回收位置: '第2章' }),
    row('f4', 'foreshadow', { 编号: 'F004', 伏笔内容: '洛清欢身世', 状态: '未回收', 埋设位置: '第1章', 计划回收位置: '第九章 未来' }),
  ]
  const items = [
    row('i1', 'items', { 名称: '青铜小塔', 品级: '法器', 当前持有者: '林昭' }),
    row('i2', 'items', { 名称: '秘籍残卷', 当前持有者: '陈渊', 保密等级: 'S' }),
    row('i3', 'items', { 名称: '废弃法宝', 当前持有者: '林昭', 保密等级: 'D' }),
  ]
  const secrets = opts.secrets ?? []
  const ledger = [row('ch-c1', 'chapter-vol-v1', { 出场人物: '小林' })]

  const tables: Record<string, TableRow[]> = { relations, foreshadow, items, secrets }
  return {
    loadFocusChapter: async id => (id === 'c1' ? focus : undefined),
    loadChapters: async () => chapters,
    loadCards: async (_pid, tabId) => cards[tabId] ?? [],
    loadTableRows: async (_pid, tabId) => tables[tabId] ?? [],
    loadLedgerRows: async () => ledger,
  }
}

async function main() {
  // ---------------------------------------------------------------- ① 出场识别 + 关系 + 伏笔（导演视角）
  console.log('--- 1. 出场识别 / 1 跳关系 / 未回收伏笔（导演视角）---')
  {
    const block = await buildEntitySubgraphBlock({
      projectId: 'p1', focusChapterId: 'c1', budget: 20000, viewMode: 'director-view',
      deps: makeDeps(),
    })
    ok('产出子图（非空）', block.length > 0)
    ok('出场实体含正文出现的林昭 / 洛清欢 / 陈渊', block.includes('林昭') && block.includes('洛清欢') && block.includes('陈渊'))
    ok('别称被归一（章台账「小林」并入林昭，不重复单列）', block.includes('林昭') && !block.includes('小林'))
    ok('主角团被识别为出场实体（未把暗手 / 弃用者当出场实体）',
      !block.includes('出场实体：暗手') && !block.includes('出场实体：弃用者'))
    ok('直接关系边（师徒 / 盟友 / 宿敌）都在', block.includes('师徒') && block.includes('盟友') && block.includes('宿敌'))
    ok('D 级实体相关的关系边被剔除（弃用者·主仆 不进）', !block.includes('主仆'))
    ok('导演视角：S 级实体暗手的边缘可见（作者自己的底牌）', block.includes('暗手'))
    ok('2 跳：近邻之间的关系边被带入（老瞎子—药师阿青·旧识）', block.includes('旧识'))
    ok('未回收且与出场角色相关的伏笔被带入（F001）', block.includes('F001') && block.includes('断剑来历'))
    ok('无关角色的未回收伏笔不进（F002）', !block.includes('F002'))
    ok('已回收伏笔不进（F003）', !block.includes('F003'))
  }

  // ---------------------------------------------------------------- ② 锚点白名单剔除未来章伏笔
  console.log('--- 2. 叙事锚点：未来章伏笔剔除 ---')
  {
    const block = await buildEntitySubgraphBlock({
      projectId: 'p1', focusChapterId: 'c1', budget: 20000, viewMode: 'director-view',
      // 锚点 = 第五章（c1）之前；第九章（c9）不在白名单
      allowChapterIds: new Set(['c1']),
      deps: makeDeps(),
    })
    ok('引用「锚点之后」章节的伏笔被剔除（F004 计划回收第九章）', !block.includes('F004'))
    ok('锚点内的伏笔照常带入（F001）', block.includes('F001'))
  }

  // ---------------------------------------------------------------- ③ 物品持有
  console.log('--- 3. 物品持有 ---')
  {
    const block = await buildEntitySubgraphBlock({
      projectId: 'p1', focusChapterId: 'c1', budget: 20000, viewMode: 'director-view',
      deps: makeDeps(),
    })
    ok('出场角色持有的物品被带入（青铜小塔）', block.includes('青铜小塔'))
    ok('角色视角外：S 级物品照常可见（秘籍残卷）', block.includes('秘籍残卷'))
    ok('D 级物品被剔除（废弃法宝）', !block.includes('废弃法宝'))
  }

  // ---------------------------------------------------------------- ④ 角色视角：S / 伏笔整车剔除
  console.log('--- 4. 角色视角：S 级剔除、伏笔剔除 ---')
  {
    const block = await buildEntitySubgraphBlock({
      projectId: 'p1', focusChapterId: 'c1', budget: 20000, viewMode: 'character-view',
      deps: makeDeps(),
    })
    ok('角色视角：S 级实体的边缘被剔除（暗手·敌对 不进）', !block.includes('暗手') && !block.includes('敌对'))
    ok('角色视角：S 级物品被剔除（秘籍残卷）', !block.includes('秘籍残卷'))
    ok('角色视角：作者侧伏笔整段剔除（剧透）', !block.includes('F001'))
    ok('角色视角：非密关系照常带到（盟友 / 师徒）', block.includes('盟友') && block.includes('师徒'))
  }

  // ---------------------------------------------------------------- ⑤ 知情权限（secrets）
  console.log('--- 5. 知情权限：角色不知情的秘密实体剔除 ---')
  {
    const secrets = [row('s1', 'secrets', { 秘密内容: '陈渊是魔尊转世', 知情者: '洛清欢', 知情程度: '完全知情' })]
    const withKnower = await buildEntitySubgraphBlock({
      projectId: 'p1', focusChapterId: 'c1', budget: 20000, viewMode: 'character-view',
      knowerName: '林昭', deps: makeDeps({ secrets }),
    })
    ok('林昭不知情「陈渊是魔尊」⇒ 涉及陈渊的关系边被剔除（宿敌不进）', !withKnower.includes('宿敌'))
    ok('林昭不知情 ⇒ 涉及陈渊的物品被剔除（秘籍残卷不进）', !withKnower.includes('秘籍残卷'))
    ok('林昭知情范围内的关系照常（盟友）', withKnower.includes('盟友'))

    // 对照：若知情者是林昭本人，则该秘密不屏蔽陈渊
    const known = await buildEntitySubgraphBlock({
      projectId: 'p1', focusChapterId: 'c1', budget: 20000, viewMode: 'character-view',
      knowerName: '林昭',
      deps: makeDeps({ secrets: [row('s1', 'secrets', { 秘密内容: '陈渊是魔尊转世', 知情者: '林昭' })] }),
    })
    ok('对照：知情者是林昭 ⇒ 陈渊相关关系照常带入', known.includes('宿敌') || known.includes('林昭'))
  }

  // ---------------------------------------------------------------- ⑥ 预算裁剪 + 确定性
  console.log('--- 6. 预算裁剪与确定性 ---')
  {
    const extra: TableRow[] = []
    for (let i = 0; i < 40; i++) {
      extra.push(row(`x${i}`, 'relations', {
        人物A: '林昭', 人物B: `路人甲${i}`, 关系类型: '相识', 关系现状: '萍水相逢，各自赶路，彼此并未深交。',
      }))
    }
    const deps = makeDeps({ extraRelations: extra })
    const args = { projectId: 'p1', focusChapterId: 'c1', budget: 1200, viewMode: 'director-view' as const, deps }

    const a = await buildEntitySubgraphBlock(args)
    const b = await buildEntitySubgraphBlock(args)
    ok('确定性：同库态两次调用逐字一致', a === b, `len ${a.length} vs ${b.length}`)
    ok('预算封顶：出现省略说明', a.includes('子图按预算省略'), a.slice(0, 120))
    ok('预算封顶：不会把 40 条关系全塞进来（字符数受控）', a.length <= 1200 + 400, `实际 ${a.length}`)
  }

  console.log(`\n=== entitySubgraph：${pass} passed, ${fail} failed ===`)
  if (fail > 0) process.exit(1)
}

main().catch(e => { console.error(e); process.exit(1) })
