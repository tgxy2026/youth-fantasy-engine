// ============ 3.8.0 · Phase 5：Web Worker 重计算调度、Node 降级等价与 500 章百万字基线 ============
import fs from 'node:fs'
import path from 'node:path'
import { runComputeTask } from '../src/lib/workers/computeBridge'
import {
  renderBookToMarkdown, renderBookToPlatformText, renderChaptersToTxt, scanTableHealthKernel,
} from '../src/lib/workers/computeKernel'
import { hashOf, toVectorBuffer } from '../src/lib/semantic/chunk'
import { SearchEngine } from '../src/lib/search/search'
import * as db from '../src/lib/db'
import { __resetMockStores } from './mock-memory'
import type { Chapter, Volume } from '../src/lib/types'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  const tail = extra ? ` :: ${extra}` : ''
  if (cond) { pass++; console.log(`PASS ${name}${tail}`) }
  else { fail++; console.log(`FAIL ${name}${tail}`) }
}

async function main() {
  // ── ① 全文检索 Worker 会话往返（Node 下走直调同构路径） ──
  {
    const sessionId = 'test-s1'
    const built = await runComputeTask('search:build', {
      sessionId,
      docs: [
        {
          id: 'ch-1', type: 'chapter', title: '第一章 青云初试',
          body: '第一章 青云初试\n\n主角林夜握紧长剑，青云剑意首次觉醒，剑光破晓。',
          chapterId: 'c1', contentStart: 10, contentRevision: 'rev1',
        },
        {
          id: 'card-1', type: 'character', title: '林夜',
          body: '性格冷峻，擅长青云剑诀', tabId: 'char-main',
        },
      ],
    })
    ok('①a 建索引返回文档数一致', built.docCount === 2)
    const hits = await runComputeTask('search:query', { sessionId, query: '青云', limit: 20 })
    ok('①b 查询召回两类命中并带正文坐标',
      hits.length === 2 && hits.some(h => h.type === 'chapter' && typeof h.matchAt === 'number') && hits.some(h => h.type === 'character'))
    const disposed = await runComputeTask('search:dispose', { sessionId })
    const afterDispose = await runComputeTask('search:query', { sessionId, query: '青云', limit: 20 })
    ok('①c dispose 释放会话后不再残留旧结果', disposed === true && afterDispose.length === 0)
  }

  // ── ② 语义切块增量比对与余弦评分 ──
  {
    const textA = '第一段内容足够长用于测试语义切块输出。'.repeat(12)
    const textB = '第二章内容有改动需要重算向量块。'.repeat(12)
    const prep0 = await runComputeTask('semantic:prepareChunks', {
      docs: [
        { kind: 'chapter', refId: 'c1', title: '章一', text: textA, secret: false },
        { kind: 'chapter', refId: 'c2', title: '章二', text: textB, secret: false },
      ],
      oldHashes: [],
      full: true,
    })
    ok('②a 全量切块产出待嵌入文档', prep0.pending.length === 2 && prep0.skipped === 0 && prep0.liveRefs.length === 2)

    const c1Chunks = prep0.pending[0].chunks
    const oldHashes: [string, string][] = c1Chunks.map((c, idx) => [`chapter::c1::${idx}`, hashOf(c.text)])
    const prepInc = await runComputeTask('semantic:prepareChunks', {
      docs: [
        { kind: 'chapter', refId: 'c1', title: '章一', text: textA, secret: false },
        { kind: 'chapter', refId: 'c2', title: '章二', text: textB, secret: false },
      ],
      oldHashes,
      full: false,
    })
    ok('②b 增量比对跳过未改动章节并只保留变动章节',
      prepInc.skipped === c1Chunks.length && prepInc.pending.length === 1 && prepInc.pending[0].doc.refId === 'c2')

    const vHits = await runComputeTask('semantic:scoreVectors', {
      queryVec: [1, 0, 0],
      items: [
        { idx: 0, vec: toVectorBuffer([0.9, 0.1, 0]) },
        { idx: 1, vec: toVectorBuffer([0, 1, 0]) },
      ],
      minScore: 0.5,
    })
    ok('②c 余弦批算按阈值过滤', vHits.length === 1 && vHits[0].idx === 0 && vHits[0].score > 0.9)

    const cKey = 'cw-cache-test'
    const cSeed = await runComputeTask('semantic:scoreVectorsCached', {
      cacheKey: cKey,
      queryVec: [1, 0, 0],
      minScore: 0.5,
      indices: [0, 1],
      rows: [
        { idx: 0, vec: toVectorBuffer([0.9, 0.1, 0]) },
        { idx: 1, vec: toVectorBuffer([0, 1, 0]) },
      ],
    })
    const cHit = await runComputeTask('semantic:scoreVectorsCached', {
      cacheKey: cKey,
      queryVec: [1, 0, 0],
      minScore: 0.5,
      indices: [0, 1],
    })
    ok('②d 缓存向量余弦评分命中缓存且与直算一致',
      !cSeed.cacheMiss && !cHit.cacheMiss
      && cHit.hits.length === 1 && cHit.hits[0].idx === 0
      && Math.abs(cHit.hits[0].score - vHits[0].score) < 1e-6)
  }

  // ── ③ 数据体检内核与导出指纹任务 ──
  {
    const drafts = await runComputeTask('health:scanTables', {
      tableTabs: [
        {
          id: 'nations', name: '国家势力', displayCol: '名称',
          columns: [{ name: '编号' }, { name: '名称' }],
        },
        {
          id: 'geography', name: '地理风物', displayCol: '名称',
          columns: [{ name: '编号' }, { name: '名称' }, { name: '所属势力', type: 'tableRef', refTab: 'nations', refCol: '名称' }],
        },
      ],
      rowsByTab: [
        ['nations', [{ id: 'n1', data: { 编号: 'N001', 名称: '青云宗' } }, { id: 'n2', data: { 编号: 'N001', 名称: '' } }]],
        ['geography', [{ id: 'g1', data: { 编号: 'G001', 名称: '外门峰', 所属势力: '幽灵宗' } }]],
      ],
    })
    ok('③a 数据体检表扫检出悬空引用 / 重复编号 / 必填空',
      drafts.some(d => d.category === '悬空引用') && drafts.some(d => d.category === '编号冲突') && drafts.some(d => d.category === '必填空'))

    const vols: Volume[] = [{ id: 'v1', projectId: 'p1', order: 0, title: '第一卷', description: '', createdAt: 1 }]
    const chs: Chapter[] = [{ id: 'c1', projectId: 'p1', volumeId: 'v1', order: 0, title: '初章', content: '    段落缩进文本', summary: '', status: '草稿', wordCount: 6, createdAt: 1, updatedAt: 1 }]
    const mdWorker = await runComputeTask('export:renderBook', { format: 'md', projectName: '测试书', volumes: vols, chapters: chs })
    ok('③b 导出任务与纯函数渲染完全一致',
      mdWorker === renderBookToMarkdown('测试书', vols, chs)
      && renderChaptersToTxt(chs, vols).includes('第一卷')
      && renderBookToPlatformText(vols, chs, { chapterTitle: 'numbered' }).includes('第1章 初章'))

    const fp1 = await runComputeTask('world:fingerprint', { tables: [{ tabId: 'nations', rows: [] }], activeSubs: { a: ['1'], b: ['2'] } })
    const fp2 = await runComputeTask('world:fingerprint', { activeSubs: { b: ['2'], a: ['1'] }, tables: [{ rows: [], tabId: 'nations' }] })
    ok('③c 世界包指纹对键序无关', fp1 === fp2 && fp1.length > 0)
  }

  // ── ④ Electron 主进程 payload IPC 无同步阻塞 ──
  {
    // 3.8.4：payload IPC 已拆到独立模块，直接检查该模块
    const payloadSrc = fs.readFileSync(path.join(process.cwd(), 'electron/payloadIpc.cjs'), 'utf8')
    const payloadBlock = payloadSrc
    /**
     * 3.8.0 · S3：payload IPC 已改为委托内容寻址仓（`casOf()`），文件操作不再写在这里。
     * 判据随之升级为两条：①这段 IPC 里不许出现同步文件调用；②真正的读写实现必须走异步。
     */
    ok('④ payload IPC 无同步阻塞（委托 CAS 引擎）',
      /casOf\(\)/.test(payloadBlock)
      && !/readFileSync|mkdirSync|unlinkSync|readdirSync/.test(payloadBlock))
    const casSrc = fs.readFileSync(path.join(process.cwd(), 'shared/casStore.cjs'), 'utf8')
    ok('④ CAS 引擎的载荷读写走异步 IO（几十 MB 也不卡主进程）',
      /await fsp\.readFile/.test(casSrc) && /await fsp\.writeFile|await writeAtomic/.test(casSrc)
      && /await gzip\(/.test(casSrc) && /await gunzip\(/.test(casSrc))
  }

  // ── ⑤ 500 章 / 百万字级性能对照（无回退验证） ──
  {
    __resetMockStores()
    await db.createProject('500章压测', '玄幻', '')
    const pid = (await db.getAllProjects())[0].id
    db.setCurrentProject(pid)
    const vols: Volume[] = []
    const chs: Chapter[] = []
    const chunkUnit = '青云宗外门晨钟响起，弟子林夜拾阶而上，远处剑光掠过云海，灵气如潮汐翻涌。'.repeat(58) // ~2088 chars, 500章 > 100万字符
    let totalChars = 0
    for (let v = 0; v < 10; v++) {
      const vol: Volume = { id: `pv-${v}`, projectId: pid, order: v, title: `第${v + 1}卷`, description: '', createdAt: v }
      vols.push(vol)
      await db.saveVolume(vol)
      for (let c = 0; c < 50; c++) {
        const idx = v * 50 + c
        const ch: Chapter = {
          id: `pc-${idx}`, projectId: pid, volumeId: vol.id, order: c,
          title: `第${idx + 1}章 剑道卷`, content: chunkUnit, summary: '',
          status: '草稿', wordCount: chunkUnit.length, createdAt: idx, updatedAt: idx,
        }
        totalChars += chunkUnit.length
        chs.push(ch)
        await db.saveChapter(ch)
      }
    }

    const t0Search = performance.now()
    const engine = new SearchEngine()
    await engine.buildInWorker({ type: 'full', features: [] })
    const res = await engine.searchAsync('青云宗 剑光', 60)
    const msSearch = performance.now() - t0Search
    engine.dispose()

    const t0Chunks = performance.now()
    const prep = await runComputeTask('semantic:prepareChunks', {
      docs: chs.map(c => ({ kind: 'chapter' as const, refId: c.id, title: c.title, text: c.content, secret: false })),
      oldHashes: [],
      full: true,
    })
    const msChunks = performance.now() - t0Chunks

    const t0Export = performance.now()
    const md = await runComputeTask('export:renderBook', { format: 'md', projectName: '500章压测', volumes: vols, chapters: chs })
    const msExport = performance.now() - t0Export

    const t0Health = performance.now()
    const hDrafts = scanTableHealthKernel({
      tableTabs: [{ id: 'terms', name: '术语', displayCol: '名称', columns: [{ name: '编号' }, { name: '名称' }] }],
      rowsByTab: [['terms', Array.from({ length: 2000 }, (_, i) => ({ id: `t-${i}`, data: { 编号: `T${i}`, 名称: `词条${i}` } }))]],
    })
    const msHealth = performance.now() - t0Health

    ok('⑤a 500 章样本达标（≥ 100 万字符）', chs.length === 500 && totalChars >= 1_000_000, `${chs.length} 章 / ${(totalChars / 10000).toFixed(1)} 万字符`)
    ok('⑤b 500 章检索建索引 + 查询耗时 ≤ 4000ms', res.length > 0 && msSearch <= 4000, `${msSearch.toFixed(1)}ms`)
    ok('⑤c 500 章语义切块 + 哈希耗时 ≤ 1500ms', prep.pending.length === 500 && msChunks <= 1500, `${msChunks.toFixed(1)}ms`)
    ok('⑤d 500 章 Markdown 导出渲染耗时 ≤ 1000ms', md.length > 1_000_000 && msExport <= 1000, `${msExport.toFixed(1)}ms`)
    ok('⑤e 2000 行表格体检扫描耗时 ≤ 500ms', hDrafts.length === 0 && msHealth <= 500, `${msHealth.toFixed(1)}ms`)
  }

  console.log(`\n———— computeWorker：${pass} 通过 / ${fail} 失败 ————`)
  if (fail > 0) process.exit(1)
}

main().catch(err => { console.error(err); process.exit(1) })
