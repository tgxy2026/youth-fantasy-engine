// 3.9.2 · Phase C3：AI 改稿分块 Diff 聚类、选择性合成与 candidateApply overrideText 回读校验
import { applySelectedHunks, buildDiffHunks } from '@/lib/editor/textDiffHunks'
import { applyCandidate, type CandidateApplyDeps } from '@/lib/revision/candidateApply'
import type { RevisionCandidate } from '@/lib/revision/revisionCandidate'
import type { RevisionJob } from '@/lib/revision/jobTypes'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

// ---------- 1. textDiffHunks 聚类与合成 ----------
{
  const before = ['第一段原文', '第二段原文', '第三段不变', '第四段原文', '第五段不变'].join('\n')
  const after = ['第一段改写', '第二段原文', '第三段不变', '第四段改写', '第五段不变'].join('\n')
  const { segments, hunks } = buildDiffHunks(before, after)
  ok('聚合成 2 个独立改动分块', hunks.length === 2, `hunks=${hunks.length}`)
  ok('全选所有分块严格等于 after', applySelectedHunks(segments, new Set(hunks.map(h => h.id))) === after)
  ok('全不选所有分块严格等于 before', applySelectedHunks(segments, new Set()) === before)

  const partial = applySelectedHunks(segments, new Set([hunks[0].id]))
  ok('只选第 1 块时保留第 2 块原文',
    partial === ['第一段改写', '第二段原文', '第三段不变', '第四段原文', '第五段不变'].join('\n'), partial)
}

// ---------- 2. candidateApply overrideText 与回读一致性 ----------
async function testApplyOverride() {
  let disk = '甲\n乙\n丙'
  const candidate: RevisionCandidate = {
    id: 'cand-1',
    jobId: 'job-1',
    projectId: 'proj-1',
    chapterId: 'ch-1',
    beforeText: '甲\n乙\n丙',
    text: '甲改\n乙\n丙改',
    summary: '分块测试',
    bytes: 12,
    generation: 1,
    status: 'pending',
    createdAt: 1,
    updatedAt: 1,
  }
  const job: RevisionJob = {
    id: 'job-1',
    projectId: 'proj-1',
    kind: 'chapter-rewrite',
    scope: { chapterId: 'ch-1' },
    params: {},
    status: 'running',
    stepCount: 1,
    currentStep: 1,
    steps: [],
    baseline: { bodyDigest: `d:${candidate.beforeText}`, createdAt: 1 },
    createdAt: 1,
    updatedAt: 1,
  }
  let stored = candidate
  const deps: CandidateApplyDeps = {
    readBody: async () => disk,
    writeBody: async t => { disk = t; return t },
    readBack: async () => disk,
    persist: async c => { stored = c },
    digest: t => `d:${t}`,
    overrideText: '甲改\n乙\n丙',
  }

  const out = await applyCandidate(job, candidate, deps)
  ok('overrideText 正常应用并通过回读校验', out.ok && disk === '甲改\n乙\n丙' && stored.status === 'applied')

  // 正文已被改动时即使带 overrideText 仍拒绝覆盖
  disk = '人工已修改'
  const staleOut = await applyCandidate(job, { ...candidate, id: 'cand-2', status: 'pending' }, { ...deps })
  ok('正文已变化时仍严格触发 stale 拒止', !staleOut.ok && staleOut.code === 'stale')
}

testApplyOverride().then(() => {
  console.log(`\n———— textDiffHunks：${pass} 通过 / ${fail} 失败 ————`)
  if (fail > 0) process.exitCode = 1
}).catch(e => {
  console.error(e)
  process.exitCode = 1
})
