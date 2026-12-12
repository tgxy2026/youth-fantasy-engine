// ============ 3.9.2 Phase 2：逆向细纲、全书总览成果引用与滚动状态矩阵 ============
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseReverseOutlineRows } from '../src/lib/bookbreak/reverseOutline'
import {
  aggregateCardsToArtefacts,
  buildBookOverviewArtefact,
  type AnalysisAggregateResult,
  type AnalysisResult,
} from '../src/lib/bookbreak/analysis'
import {
  buildReferenceBlock,
  dimensionLabelOf,
  referenceCardsOf,
} from '../src/lib/creative/reference'
import type { ArtefactStore } from '../src/lib/artefacts/types'
import {
  ROLLING_STATE_MAX_CHARS,
  advanceRollingState,
  clampRollingStateText,
  formatRollingStateBlock,
  loadRollingState,
  mergeRollingStateFromChapter,
  normalizeRollingStateDoc,
  resetRollingState,
  saveRollingState,
} from '../src/lib/creative/rollingState'
import { captureOwnedOperation } from '../src/lib/storage/ownedOperation'
import * as db from '../src/lib/db'
import { __resetMockStores } from './mock-memory'

let pass = 0
let fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) {
    pass++
    console.log(`PASS ${name}`)
  } else {
    fail++
    console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`)
  }
}

async function main() {
  // ---------- 1. W1-2 Part A：逆向章节细纲草稿解析 ----------
  {
    const units = [
      { index: 1, title: '第1章 测灵废脉' },
      { index: 2, title: '第2章 黑市残卷' },
    ]
    const raw = JSON.stringify([
      {
        chapterIndex: 1,
        title: '第1章 测灵废脉',
        event: '陈渊被判废脉，当夜觉醒神体',
        function: '开局冲突',
        characters: '陈渊、陈瑶',
        hook: '识海传来神秘声音',
        emotion: '压抑→觉醒',
      },
      { chapterIndex: 1, title: '重复章节', event: '应被跳过' },
      { chapterIndex: 2, title: '空条目跳过', event: '', hook: '' },
    ])
    const rows = parseReverseOutlineRows(raw, units)
    ok(
      'parseReverseOutlineRows 输出 chapter-outline 与 :: 字段并过滤重复/空条目',
      rows.length === 1 &&
        rows[0].tabId === 'chapter-outline' &&
        rows[0].nameKey === '一、本章定位::章节号/标题' &&
        rows[0].fields.some(f => f.key === '一、本章定位::本章一句话事件' && f.value.includes('神体')) &&
        rows[0].fields.some(f => f.key === '三、爽点与钩子::章末钩子' && f.value.includes('神秘声音')),
      JSON.stringify(rows),
    )
  }

  // ---------- 2. W1-2 Part B & W2-4：全书拆解总览蒸馏与参考注入 ----------
  {
    const emptyRes: AnalysisResult = {
      units: [],
      cards: [],
      dimensions: ['scene'],
      aborted: false,
      coverage: {
        plannedUnits: 0,
        completedUnits: 0,
        failedUnits: 0,
        skippedUnits: 0,
        truncated: false,
        plannedChars: 0,
        processedChars: 0,
      },
    }
    ok('buildBookOverviewArtefact 无卡片且无聚合时返回 null', buildBookOverviewArtefact(emptyRes, null, 'p1') === null)

    const sampleRes: AnalysisResult = {
      ...emptyRes,
      cards: [
        {
          id: 'c1',
          dimension: 'scene',
          title: '雨夜破门伏笔',
          content: '以雨夜急敲门制造紧迫感，三句对白点明追兵临近',
          claim: 'observed',
          evidence: { chapterTitle: '第1章', quote: '雨点砸在瓦片上', verified: true },
          unitIndex: 0,
          chapterTitle: '第1章',
        },
        {
          id: 'c2',
          dimension: 'turning',
          title: '假盟友反水',
          content: '末尾暴露盟友密信',
          claim: 'inferred',
          unitIndex: 1,
          chapterTitle: '第2章',
        },
      ],
      coverage: { ...emptyRes.coverage, plannedUnits: 2, completedUnits: 2, processedChars: 4000 },
    }
    const agg: AnalysisAggregateResult = {
      state: 'completed',
      materialChars: 300,
      cards: [
        {
          id: 'a1',
          dimension: 'pacing-curve',
          title: '前两章紧节奏开门',
          content: '连续高压冲突不水过渡',
          basis: ['第1章', '第2章'],
          basisVerified: true,
          claim: 'observed',
        },
      ],
    }

    const aggArt = aggregateCardsToArtefacts(agg, 'p1')
    ok(
      'aggregateCardsToArtefacts 转为 reference draft 成果',
      aggArt.length === 1 && aggArt[0].kind === 'reference' && aggArt[0].state === 'draft',
    )

    const overview = buildBookOverviewArtefact(sampleRes, agg, 'p1')
    ok(
      'buildBookOverviewArtefact 生成 observed book-overview 参考成果',
      !!overview &&
        overview.kind === 'reference' &&
        overview.state === 'draft' &&
        (overview.payload as { dimension: string; claim: string }).dimension === 'book-overview' &&
        (overview.payload as { claim: string }).claim === 'observed',
      JSON.stringify(overview?.payload),
    )

    const inferredOnlyRes: AnalysisResult = {
      ...sampleRes,
      cards: [sampleRes.cards[1]],
    }
    const inferredOverview = buildBookOverviewArtefact(inferredOnlyRes, null, 'p1')
    ok(
      'buildBookOverviewArtefact 仅推测卡时保持 claim === inferred',
      !!inferredOverview && (inferredOverview.payload as { claim: string }).claim === 'inferred',
    )

    if (overview) {
      const store: ArtefactStore = { formatVersion: 1, items: [overview, ...aggArt] }
      const cards = referenceCardsOf(store)
      const block = buildReferenceBlock(cards, [overview.id])
      ok(
        'W2-4 overview 成果可直通 referenceCardsOf 与 buildReferenceBlock',
        dimensionLabelOf('book-overview') === '全书拆解总览' &&
          block.usedIds.length === 1 &&
          block.text.includes('全书拆解总览') &&
          block.text.includes('雨夜破门伏笔'),
        JSON.stringify({ label: dimensionLabelOf('book-overview'), used: block.usedIds }),
      )
    }
  }

  // ---------- 3. W2-2：滚动状态矩阵纯函数与上限 ----------
  {
    const longText = Array.from({ length: 40 }, (_, i) => `第${i + 1}章：主角修为突破并取得关键残图第${i + 1}片`).join('\n')
    const clamped = clampRollingStateText(longText, ROLLING_STATE_MAX_CHARS)
    ok(
      'clampRollingStateText 严格限制 <= 800 字且保留近期尾部',
      clamped.length <= ROLLING_STATE_MAX_CHARS && clamped.includes('第40章') && !clamped.includes('第1章：'),
      `len=${clamped.length}`,
    )

    let doc = normalizeRollingStateDoc(null, 'p1')
    for (let i = 1; i <= 30; i++) {
      doc = mergeRollingStateFromChapter(doc, {
        chapterNo: i,
        chapterId: `c${i}`,
        chapterTitle: `风起第${i}幕`,
        chapterSummary: '完成阶段突破并收获关键线索，同时与反派势力结下死仇',
        addedSettings: [`古剑${i}`],
      })
    }
    ok(
      'mergeRollingStateFromChapter 连续累积仍守住 <= 800 字上限',
      doc.schema === 1 && doc.summary.length <= ROLLING_STATE_MAX_CHARS && doc.lastChapterNo === 30 && doc.summary.includes('第30章'),
      `len=${doc.summary.length}`,
    )

    ok('formatRollingStateBlock 空态返回空串', formatRollingStateBlock(null) === '' && formatRollingStateBlock({ ...doc, summary: '' }) === '')
    ok('formatRollingStateBlock 非空带矩阵标题', formatRollingStateBlock(doc).includes('滚动状态矩阵'))
  }

  // ---------- 4. W2-2：settingsKV 读写、串行并发安全与 OwnedOperation 隔离 ----------
  {
    __resetMockStores()
    await db.setCurrentProject('proj-roll-1')
    const initial = await loadRollingState('proj-roll-1')
    ok('loadRollingState 初始为空且 schema 为 1', initial.schema === 1 && initial.summary === '')

    const saved = await saveRollingState('proj-roll-1', '主角身处青岚山，伤势未愈', { editedByUser: true, lastChapterNo: 3 })
    ok('saveRollingState 保存并标记 editedByUser', saved.editedByUser && saved.lastChapterNo === 3 && saved.summary.includes('青岚山'))

    await Promise.all([
      advanceRollingState('proj-roll-1', { chapterNo: 4, chapterTitle: '入谷', chapterSummary: '取得灵药' }),
      advanceRollingState('proj-roll-1', { chapterNo: 5, chapterTitle: '围攻', chapterSummary: '遭伏击重伤' }),
    ])
    const afterConcurrent = await loadRollingState('proj-roll-1')
    ok(
      'advanceRollingState 串行队列不丢并发写',
      afterConcurrent.summary.includes('第4章') && afterConcurrent.summary.includes('第5章') && afterConcurrent.lastChapterNo === 5,
      afterConcurrent.summary,
    )

    const staleOwner = captureOwnedOperation('proj-roll-1')
    await db.setCurrentProject('proj-roll-2')
    let rejected = false
    try {
      await saveRollingState('proj-roll-1', '越权滞后写回', {}, staleOwner)
    } catch {
      rejected = true
    }
    ok('OwnedOperation 拦截切项目后的滞后写回', rejected)

    await db.setCurrentProject('proj-roll-1')
    const reset = await resetRollingState('proj-roll-1')
    ok('resetRollingState 清空矩阵并归零章节号', reset.summary === '' && reset.lastChapterNo === 0)
  }

  // ---------- 5. Phase 2 源码接线契约 ----------
  {
    const root = process.cwd()
    const read = (rel: string) => readFileSync(resolve(root, rel), 'utf8')
    const runSrc = read('src/lib/bookbreak/run.ts')
    const panelSrc = read('src/components/bookbreak/BookBreakPanel.tsx')
    const autoSrc = read('src/lib/outline/autoContinue.ts')
    const planSrc = read('src/lib/creative/continuationPlan.ts')
    const setupSrc = read('src/components/creative/CreativeSetupSection.tsx')

    ok(
      'Phase 2 源码全链路接线到位',
      runSrc.includes('extractOutlines') &&
        runSrc.includes('buildReverseOutlineDrafts') &&
        panelSrc.includes('extractOutlines') &&
        autoSrc.includes('mergeRollingStateIntoReference') &&
        autoSrc.includes('recordChapterRollingStateSafe') &&
        planSrc.includes('loadRollingState') &&
        planSrc.includes('rollingState392') &&
        setupSrc.includes('RollingStateCard'),
    )
  }

  console.log(`\n—— workflowPhase2 用例结束：${pass} 通过 / ${fail} 失败`)
  if (fail) process.exit(1)
}

void main()
