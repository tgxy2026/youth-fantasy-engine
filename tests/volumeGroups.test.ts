// ============ 中长篇分卷分组（卷组）单测与结构守卫 · 4.1.6 ============
import fs from 'node:fs'
import path from 'node:path'
import type { Volume, VolumeGroup, Chapter } from '../src/lib/types'
import { chapterSeqMap } from '../src/lib/outline/chapterSeq'
import {
  buildVolumeTreeEntries,
  nextVolumeGroupOrder,
  nextVolumeGroupTitle,
  normalizeVolumeGroups,
  planDissolveVolumeGroup,
  planInsertVolumeInGroup,
  planMoveVolumeToGroup,
  planReorderVolumeGroup,
  syncDraggedVolumeGroup,
  validGroupIdOfVolume,
} from '../src/lib/outline/volumeGroups'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const mkVol = (id: string, order: number, opts: Partial<Volume> = {}): Volume => ({
  id, projectId: 'p1', order, title: `卷${id}`, description: '', createdAt: 0, ...opts,
})
const mkCh = (id: string, volumeId: string, order: number): Chapter => ({
  id, projectId: 'p1', volumeId, order, title: `章${id}`, content: '', summary: '',
  status: '草稿', wordCount: 0, createdAt: 0, updatedAt: 0,
})
const mkGroup = (id: string, title: string, order: number): VolumeGroup => ({ id, title, order });

// 1. 规范化与命名
{
  const norm = normalizeVolumeGroups([
    mkGroup('g2', '主角B', 5),
    mkGroup('g1', '  主角A  ', 1),
    mkGroup('g1', '重复', 2),
    { id: '  ', title: '空ID', order: 0 },
  ])
  ok('规范化去重、过滤非法项并重编 order',
    norm.length === 2 && norm[0].id === 'g1' && norm[0].title === '主角A' && norm[0].order === 0 && norm[1].order === 1,
    JSON.stringify(norm))
  ok('默认卷组序号与标题避重',
    nextVolumeGroupOrder(norm) === 2 && nextVolumeGroupTitle([mkGroup('a', '卷组 1', 0)]) === '卷组 2')
}

// 2. 树构造：自由卷恒最前、空卷组可见、交错/悬空 groupId 容错
{
  const groups = [mkGroup('gA', '主角A', 0), mkGroup('gEmpty', '空卷组', 1)]
  const vols = [
    mkVol('vFree', -1, { isFree: true, groupId: 'gA' }),
    mkVol('v1', 0, { groupId: 'gA' }),
    mkVol('v2', 1),
    mkVol('v3', 2, { groupId: 'gA' }),      // 模拟同步交错
    mkVol('v4', 3, { groupId: 'ghost' }),   // 悬空 groupId
  ]
  const entries = buildVolumeTreeEntries(vols, groups)
  ok('自由卷始终顶层最前且忽略 groupId',
    entries[0].kind === 'vol' && entries[0].volume.id === 'vFree' && validGroupIdOfVolume(vols[0], groups) === null)
  ok('交错同组卷安全收拢到一个卷组节点且不丢不重',
    entries[1].kind === 'group' && entries[1].group.id === 'gA'
      && entries[1].volumes.map(v => v.id).join(',') === 'v1,v3',
    JSON.stringify(entries.map(e => e.key)))
  ok('悬空 groupId 卷安全回落为顶层未分组',
    entries[2].kind === 'vol' && entries[2].volume.id === 'v2'
      && entries[3].kind === 'vol' && entries[3].volume.id === 'v4')
  ok('空卷组仍保留在末尾便于拖入或新建',
    entries[4].kind === 'group' && entries[4].group.id === 'gEmpty' && entries[4].volumes.length === 0)
}

// 3. 方案 A：移入/移出卷组保持物理连续，且与 chapterSeqMap 编号一致
{
  const groups = [mkGroup('gA', '主角A', 0), mkGroup('gB', '主角B', 1)]
  const vols = [
    mkVol('vFree', -1, { isFree: true }),
    mkVol('v1', 0, { groupId: 'gA' }),
    mkVol('v2', 1),
    mkVol('v3', 2, { groupId: 'gB' }),
    mkVol('v4', 3),
  ]
  const moved = planMoveVolumeToGroup(vols, groups, 'v4', 'gA')
  const reals = moved.nextVolumes.filter(v => !v.isFree)
  ok('移入卷组自动排到组尾并重编连续 order',
    reals.map(v => `${v.id}:${v.order}:${v.groupId ?? '-'}`).join(',') === 'v1:0:gA,v4:1:gA,v2:2:-,v3:3:gB',
    JSON.stringify(reals))
  ok('orderChanged 为 true', moved.orderChanged === true)
  const chs = [mkCh('c1', 'v1', 0), mkCh('c2', 'v2', 0), mkCh('c3', 'v3', 0), mkCh('c4', 'v4', 0)]
  const seq = chapterSeqMap(moved.nextVolumes, chs)
  ok('树显示顺序与全局正文序号 100% 一致',
    seq.get('c1') === 1 && seq.get('c4') === 2 && seq.get('c2') === 3 && seq.get('c3') === 4,
    JSON.stringify([...seq.entries()]))

  // 自由卷禁入卷组
  const freeAttempt = planMoveVolumeToGroup(vols, groups, 'vFree', 'gA')
  ok('自由卷无法被移入卷组', freeAttempt.dirtyVolumes.length === 0 && freeAttempt.orderChanged === false)

  // 移出卷组放到原组剩余成员之后，避免劈裂原组
  const out = planMoveVolumeToGroup(moved.nextVolumes, groups, 'v1', null)
  const outReals = out.nextVolumes.filter(v => !v.isFree)
  ok('移出卷组放到原组末尾避免劈裂原组',
    outReals.map(v => `${v.id}:${v.groupId ?? '-'}`).join(',') === 'v4:gA,v1:-,v2:-,v3:gB',
    JSON.stringify(outReals))
}

// 4. 组内新建卷（含既有 order 空洞场景不撞号）
{
  const groups = [mkGroup('gA', '主角A', 0)]
  const vols = [mkVol('v1', 0, { groupId: 'gA' }), mkVol('v2', 5), mkVol('v3', 8)]
  const ins = planInsertVolumeInGroup(vols, groups, 'gA')
  ok('组内新建卷插到组尾且后续卷重编不撞号',
    ins.insertOrder === 1 && ins.shiftedVolumes.map(v => `${v.id}:${v.order}`).join(',') === 'v2:2,v3:3',
    JSON.stringify(ins))
}

// 5. 整组拖拽重排
{
  const groups = [mkGroup('gA', '主角A', 0), mkGroup('gB', '主角B', 1)]
  const vols = [
    mkVol('vFree', -1, { isFree: true }),
    mkVol('v1', 0, { groupId: 'gA' }),
    mkVol('v2', 1, { groupId: 'gA' }),
    mkVol('v3', 2, { groupId: 'gB' }),
    mkVol('v4', 3, { groupId: 'gB' }),
  ]
  const reordered = planReorderVolumeGroup(vols, groups, 'gB', 'group', 'gA', 'before')
  const reals = reordered.nextVolumes.filter(v => !v.isFree)
  ok('整组移到目标卷组之前，成员连续且 group.order 同步',
    reals.map(v => v.id).join(',') === 'v3,v4,v1,v2'
      && reordered.nextGroups.map(g => g.id).join(',') === 'gB,gA'
      && reordered.nextVolumes[0].isFree === true,
    JSON.stringify(reordered))
}

// 6. 拖拽卷落到另一卷时自动继承目标组
{
  const groups = [mkGroup('gA', '主角A', 0)]
  const vols = [mkVol('v1', 0, { groupId: 'gA' }), mkVol('v2', 1)]
  const syncedIn = syncDraggedVolumeGroup(vols, groups, 'v2', 'v1')
  const syncedOut = syncDraggedVolumeGroup([mkVol('v1', 0, { groupId: 'gA' }), mkVol('v2', 1)], groups, 'v1', 'v2')
  ok('拖入组内继承 groupId，拖到未分组卷清除 groupId',
    syncedIn.find(v => v.id === 'v2')?.groupId === 'gA'
      && syncedOut.find(v => v.id === 'v1')?.groupId === undefined)
}

// 7. 解散卷组：绝不删卷、不动 order
{
  const groups = [mkGroup('gA', '主角A', 0), mkGroup('gB', '主角B', 1)]
  const vols = [
    mkVol('v1', 0, { groupId: 'gA' }),
    mkVol('v2', 1, { groupId: 'gA' }),
    mkVol('v3', 2, { groupId: 'gB' }),
  ]
  const res = planDissolveVolumeGroup(vols, groups, 'gA')
  ok('解散卷组仅清除 groupId 且保留原始 order',
    res.nextGroups.length === 1 && res.nextGroups[0].id === 'gB' && res.nextGroups[0].order === 0
      && res.dirtyVolumes.length === 2
      && res.dirtyVolumes.every(v => v.groupId === undefined)
      && res.dirtyVolumes[0].order === 0 && res.dirtyVolumes[1].order === 1,
    JSON.stringify(res))
}

// 8. 接线守卫：仅中长篇（!pieceMode / !isCollection）启用卷组
{
  const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')
  const tree = read('src/components/editor/NovelEditorChapterTree.tsx')
  const model = read('src/components/editor/useNovelEditorModel.ts')
  ok('仅非合集长篇启用 useVolumeGroups（短篇/散文合集关闭）',
    /isCollection = ctx\.collection === 'short-story' \|\| ctx\.collection === 'essay'/.test(model)
      && /enabled:\s*!isCollection/.test(model))
  ok('章节树仅在 !pieceMode 时显示卷组按钮与移入菜单',
    tree.includes('{!pieceMode && (') && tree.includes('!pieceMode && !free && onMoveVolumeToGroup'))
}

console.log(`\nvolumeGroups: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exitCode = 1
