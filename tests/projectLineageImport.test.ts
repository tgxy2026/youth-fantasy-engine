// ============ 4.0.5 · 跨设备导出/导入项目同源标识（lineageId）与合并更新 ============
import fs from 'node:fs'
import path from 'node:path'
import * as db from '../src/lib/db'
import type { ProjectBundle } from '../src/lib/db'
import type { Chapter, Project } from '../src/lib/types'
import { DEMO_PROJECT_NAME } from '../src/lib/constants'
import { planAsCopy } from '../src/lib/sync/projectAsCopy'
import { summarizeBundleStats } from '../src/lib/db/projectImportMatch'
import { __resetMockStores, memoryOps } from './mock-memory'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

async function seedBook(name: string, opts?: { projectType?: 'full' | 'custom'; features?: string[]; updatedAt?: number }) {
  const p = await db.createProject(name, '东方修真', '原始简介', '', opts?.projectType ?? 'full', opts?.features)
  if (opts?.updatedAt !== undefined) {
    await memoryOps.put('projects', { ...p, updatedAt: opts.updatedAt })
  }
  db.setCurrentProject(p.id)
  const vol = { id: `vol-${p.id}`, projectId: p.id, order: 0, title: '第一卷', description: '卷简介', createdAt: 1000 }
  await memoryOps.put('volumes', vol)
  const ch: Chapter = {
    id: `ch-${p.id}-1`,
    projectId: p.id,
    volumeId: vol.id,
    order: 0,
    title: '第一章',
    content: 'A 电脑原始正文内容',
    summary: '初稿',
    status: '草稿',
    wordCount: 10,
    createdAt: 1000,
    updatedAt: opts?.updatedAt ?? 1000,
  }
  await memoryOps.put('chapters', ch)
  await memoryOps.put('snapshots', {
    id: `snap-${p.id}-1`,
    projectId: p.id,
    chapterId: ch.id,
    chapterTitle: ch.title,
    content: 'AI 初版快照内容',
    wordCount: 8,
    createdAt: 1200,
    source: 'ai-rewrite',
  })
  return { project: (await db.getProject(p.id))!, vol, ch }
}

async function main() {
  // ① A → B → A 往返：同源标识贯穿、更新合并为单一项目、强制安全预备份、快照去重
  {
    __resetMockStores()
    const a = await seedBook('山海纪', { projectType: 'custom', features: ['chapters', 'world'], updatedAt: 1000 })
    const aDump = await memoryOps.getAll('projects')
    const bundleFromA = await db.exportProject(a.project.id)
    ok('A 导出包自动携带 lineageId（老项目回退自身 id）',
      bundleFromA.lineageId === a.project.id && bundleFromA.project.lineageId === a.project.id,
      JSON.stringify({ top: bundleFromA.lineageId, inner: bundleFromA.project.lineageId, id: a.project.id }))

    // 模拟 B 电脑（空库导入）
    __resetMockStores()
    const pidB = await db.importProject(bundleFromA)
    const projB = await db.getProject(pidB)
    ok('B 导入获得新本地 id 但保留 A 的 lineageId', !!projB && pidB !== a.project.id && projB.lineageId === a.project.id)
    db.setCurrentProject(pidB)
    const bVols = await db.getVolumesFor(pidB)
    const bChs = await db.getChaptersFor(pidB)
    await db.saveChapter({
      ...bChs[0],
      content: 'B 电脑编辑后的正文内容',
      wordCount: 12,
      updatedAt: 5000,
    })
    await db.saveChapter({
      id: 'ch-b-added',
      projectId: pidB,
      volumeId: bVols[0].id,
      order: 1,
      title: '第二章',
      content: 'B 电脑新增第二章',
      summary: '',
      status: '草稿',
      wordCount: 9,
      createdAt: 5000,
      updatedAt: 5000,
    })
    await memoryOps.put('projects', { ...(await db.getProject(pidB))!, name: '山海纪（改名版）', projectType: 'full', updatedAt: 5000 })
    const bundleFromB = await db.exportProject(pidB)
    ok('B 改名并编辑后再次导出仍保留原始 lineageId', bundleFromB.lineageId === a.project.id && bundleFromB.project.lineageId === a.project.id)

    // 模拟 C 电脑中转一次（A → B → C → A）
    __resetMockStores()
    const pidC = await db.importProject(bundleFromB)
    const bundleFromC = await db.exportProject(pidC)
    ok('多端接力 A→B→C 导出仍保留原始 lineageId', bundleFromC.lineageId === a.project.id)

    // 回到 A 电脑原始状态
    __resetMockStores()
    const a2 = await seedBook('山海纪', { projectType: 'custom', features: ['chapters', 'world'], updatedAt: 1000 })
    // 复用原始 id，模拟从未离开的 A 电脑
    await memoryOps.del('projects', a2.project.id)
    await memoryOps.put('projects', { ...aDump[0] as Project })
    const volsA = await memoryOps.getAll<{ id: string; projectId: string }>('volumes')
    for (const v of volsA) await memoryOps.put('volumes', { ...v, projectId: a.project.id })
    const chsA = await memoryOps.getAll<{ id: string; projectId: string }>('chapters')
    for (const c of chsA) await memoryOps.put('chapters', { ...c, projectId: a.project.id })
    const snapsA = await memoryOps.getAll<{ id: string; projectId: string }>('snapshots')
    for (const s of snapsA) await memoryOps.put('snapshots', { ...s, projectId: a.project.id })

    const projectsOnA = await db.getAllProjects()
    const match = db.findImportTargetMatch(bundleFromC, projectsOnA)
    ok('导回 A 时按 lineageId 精准命中（即使书名已改）', match.kind === 'lineage' && match.target?.id === a.project.id)
    ok('更新包时间新于本机时 freshness=newer', match.freshness === 'newer', match.freshness)

    const outcome = await db.replaceProjectFromBundle(match.target!.id, bundleFromC)
    ok('更新合并成功并返回原项目 id 与预备份 id', outcome.ok && outcome.targetProjectId === a.project.id && !!outcome.preBackupId)
    const allAfter = await db.getAllProjects()
    ok('更新后 A 电脑仍只有 1 个项目（未产生重复项目）', allAfter.length === 1 && allAfter[0].id === a.project.id, JSON.stringify(allAfter))
    ok('更新后同步了新书名、projectType 与 features 清理',
      allAfter[0].name === '山海纪（改名版）' && allAfter[0].projectType === 'full' && allAfter[0].features === undefined,
      JSON.stringify(allAfter[0]))
    const updatedChs = await db.getChaptersFor(a.project.id)
    ok('更新后包含 B 电脑的编辑内容与新增第二章',
      updatedChs.length === 2
      && updatedChs.some(c => c.content === 'B 电脑编辑后的正文内容')
      && updatedChs.some(c => c.title === '第二章' && c.content === 'B 电脑新增第二章'),
      JSON.stringify(updatedChs))
    const preBackup = await db.getBackupPayload(outcome.preBackupId!)
    ok('自动创建的预备份保留了 A 电脑更新前原正文',
      !!preBackup && preBackup.chapters.some(c => c.content === 'A 电脑原始正文内容'))
    const snapsAfter1 = await memoryOps.getAll<{ projectId: string; chapterId: string; source?: string }>('snapshots')
    const aiSnapsAfter1 = snapsAfter1.filter(s => s.projectId === a.project.id && s.source === 'ai-rewrite')
    const ch1After = updatedChs.find(c => c.title === '第一章')
    ok('重复往返后相同 AI 快照已去重（只有 1 份）且重指向新章 id',
      aiSnapsAfter1.length === 1 && !!ch1After && aiSnapsAfter1[0].chapterId === ch1After.id,
      JSON.stringify({ count: aiSnapsAfter1.length, snapCh: aiSnapsAfter1[0]?.chapterId, ch1: ch1After?.id }))
  }

  // ② 显式另存为副本（asCopy: true）与云端 planAsCopy 必须隔离 lineageId
  {
    __resetMockStores()
    const orig = await seedBook('独立副本测试', { updatedAt: 2000 })
    const bundle = await db.exportProject(orig.project.id)
    const copyId = await db.importProject(bundle, { asCopy: true })
    const copyProj = await db.getProject(copyId)
    ok('asCopy 导入生成独立 lineageId（不等于原项目）', !!copyProj?.lineageId && copyProj.lineageId === copyId && copyProj.lineageId !== orig.project.id)
    const copyBundle = await db.exportProject(copyId)
    const match = db.findImportTargetMatch(copyBundle, [orig.project, copyProj!])
    ok('独立副本再导出匹配到副本自身而非原书', match.kind === 'lineage' && match.target?.id === copyId)

    const cloudCopy = planAsCopy({
      manifest: {
        protocol: 1,
        createdAt: 1,
        project: { name: '独立副本测试', genre: '东方修真', projectType: 'full' },
        counts: {},
        objects: [{ kind: 'chapters', hash: 'a'.repeat(64), bytes: 1, records: 1 }],
        assets: [],
        tombstones: [],
        revision: 1,
        snapshotId: 'snap-1',
      },
      loaded: { ['a'.repeat(64)]: [{ id: 'c1', projectId: orig.project.id, title: '第一章' }] },
      baseProject: { ...orig.project, lineageId: 'lineage-original' },
    })
    ok('云端另存为新书剥离原书 lineageId', cloudCopy.ok && !cloudCopy.bundle?.project.lineageId)
  }

  // ③ 兼容旧版无 lineageId 导出包 & 已分裂同名旧项目双向绑定
  {
    __resetMockStores()
    const a = await seedBook('旧版分裂作品', { updatedAt: 1000 })
    const legacyFromB: ProjectBundle = {
      app: 'youth-fantasy-engine',
      version: 3,
      exportedAt: 3000,
      project: {
        id: 'legacy-b-id',
        name: '旧版分裂作品',
        genre: '东方修真',
        intro: '',
        createdAt: 2000,
        updatedAt: 3000,
        projectType: 'full',
      },
      volumes: [{ id: 'vb', projectId: 'legacy-b-id', order: 0, title: '第一卷', description: '', createdAt: 2000 }],
      chapters: [{
        id: 'cb', projectId: 'legacy-b-id', volumeId: 'vb', order: 0, title: '第一章',
        content: '旧版 B 修改正文', summary: '', status: '草稿', wordCount: 8, createdAt: 2000, updatedAt: 3000,
      }],
      formData: [], tableRows: [], cardRecords: [],
    }
    const nameMatch = db.findImportTargetMatch(legacyFromB, [a.project])
    ok('无同源标识但精确同名命中 kind=name', nameMatch.kind === 'name' && nameMatch.target?.id === a.project.id)

    await db.replaceProjectFromBundle(a.project.id, legacyFromB)
    const linkedA = await db.getProject(a.project.id)
    ok('同名旧包更新后自动固化 B 的同源标识实现双向关联', linkedA?.lineageId === 'legacy-b-id', JSON.stringify(linkedA))

    const olderBundle: ProjectBundle = { ...legacyFromB, exportedAt: 500, project: { ...legacyFromB.project, updatedAt: 500 } }
    const olderMatch = db.findImportTargetMatch(olderBundle, [linkedA!])
    ok('导入包早于本机版本时返回 freshness=older', olderMatch.kind === 'lineage' && olderMatch.freshness === 'older')
  }

  // ④ 示范项目保护
  {
    __resetMockStores()
    const demo = await seedBook(DEMO_PROJECT_NAME, { updatedAt: 1000 })
    const demoBundle: ProjectBundle = {
      app: 'youth-fantasy-engine', version: 3, exportedAt: 2000,
      project: { id: 'other-demo', name: DEMO_PROJECT_NAME, genre: '东方修真', intro: '', createdAt: 1, updatedAt: 2000, projectType: 'full' },
      volumes: [], chapters: [], formData: [], tableRows: [], cardRecords: [],
    }
    ok('示范项目不走同名自动匹配', db.findImportTargetMatch(demoBundle, [demo.project]).kind === 'none')
    const sameDemoLineage = await db.exportProject(demo.project.id)
    const demoMatch = db.findImportTargetMatch(sameDemoLineage, [demo.project])
    ok('同源命中示范项目时标 targetIsDemo=true', demoMatch.kind === 'lineage' && demoMatch.targetIsDemo === true)
  }

  // ⑤ 入口接线静态检查与统计纯函数
  {
    const hub = fs.readFileSync(path.join(process.cwd(), 'src/components/app/ProjectHub.tsx'), 'utf8')
    const bm = fs.readFileSync(path.join(process.cwd(), 'src/components/app/BackupManager.tsx'), 'utf8')
    const flow = fs.readFileSync(path.join(process.cwd(), 'src/components/app/importProjectFlow.tsx'), 'utf8')
    const stats = summarizeBundleStats({
      exportedAt: 2000,
      project: { id: 'p-stat', name: '统计测试', updatedAt: 2000 },
      volumes: [{}],
      chapters: [{ wordCount: 5 }],
    })
    ok('summarizeBundleStats 正确汇总卷/章/字数', stats.volumes === 1 && stats.chapters === 1 && stats.words === 5, JSON.stringify(stats))
    ok('importProjectFlow 含同源匹配与加密/合并流程', flow.includes('findImportTargetMatch(') && flow.includes('replaceProjectFromBundle('))
    ok('ProjectHub 导入入口接入 importProjectBundleWithMatch', hub.includes('importProjectBundleWithMatch('))
    ok('BackupManager 导入迁移包入口接入 importProjectBundleWithMatch', bm.includes('importProjectBundleWithMatch('))
  }

  console.log(`\nprojectLineageImport: ${pass} passed, ${fail} failed`)
  if (fail) process.exit(1)
}

main()
