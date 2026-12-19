// ============ 示范项目补全数据装配（4.0 全功能可验收） ============
//
// 目的：补齐示范项目原本空白的 9 项体验数据：
//   1. 主地图预置图钉（关联 + 自由）
//   2. 创作轨迹历史快照（CH1 / CH30）
//   3. 段落批注（CH1 / CH30）
//   4. 场景节拍（CH1 / CH30）
//   5. 我的参考资料（KB 2.0，2 篇；Node 无 IndexedDB 环境静默跳过）
//   6. 世界引擎（苍澜大陆（示范）v1 封存版，跨项目幂等复用）
//   7. 酒馆推演报告（挂接示范剧情推演会话，回填真实记录 id）
//   8. 酒馆故事 / 剧本 / 自由角色卡（含记忆与日记）/ 自由对话（全局幂等，绝不覆盖用户自建或改过的卡）
//   9. 跑团互动 4.0 示范局（场景卡 / 时钟 / 议程 / 事实 / 线索 / 秘密 / 结局 / 存档检查点）

import * as db from '@/lib/db'
import { uid } from '@/lib/app/id'
import { chapterNotesKey, type ChapterNoteCategory, type ChapterNotesDoc } from '@/lib/editor/chapterNotes'
import { chapterBeatsKey, type ChapterBeatsDoc } from '@/lib/editor/chapterBeats'
import { createWorldFromCurrentProject, freezeWorld } from '@/lib/world/worlds'
import { emptyVars } from '@/lib/tavern/vars'
import { addRunCheckpoint, newRun, saveRun } from '@/lib/run/store'
import type { CardRecord, Chapter } from '@/lib/types'
import type { TavernFinding, TavernFindingLevel, TavernSession, FreeCharacter } from '@/lib/tavern/types'
import type { WorldEntry } from '@/lib/tavern/worldBook'
import type {
  RunActionKind, RunAgenda, RunClock, RunClue, RunClueSource,
  RunEnding, RunFact, RunOutcome, RunScenario, RunSecret, RunWorldRef,
} from '@/lib/run/runTypes'

interface SeedExtrasJson {
  MAP_PINS: Array<{ id: string; geoName?: string; name: string; x: number; y: number; kind?: string }>
  KB_DOCS: Array<{
    title: string
    sourceType: 'txt' | 'md' | 'docx' | 'paste'
    tags: string[]
    source: string
    note: string
    enabled: boolean
    text: string
  }>
  CHAPTER_NOTES: Array<{ chapterIndex: number; category: ChapterNoteCategory; quote: string; body: string }>
  CHAPTER_BEATS: Array<{ chapterIndex: number; beats: Array<{ text: string; done: boolean }> }>
  TAVERN_REPORT: {
    overview: string
    findings: Array<{ level: TavernFindingLevel; targetTabId: string; targetLabel: string; detail: string; suggestion?: string }>
  }
  TAVERN_STORY: { name: string; setting: string; entries: WorldEntry[] }
  TAVERN_SCRIPTS: Array<{ name: string; situation: string; opening: string; playerRole: string; goal: string; taboo: string }>
  TAVERN_FREE_CHARS: Array<{
    seededFrom: string
    name: string
    world: string
    profile: FreeCharacter['profile']
    conduct: FreeCharacter['conduct']
    examples: string
    memory: { longTerm: string; facts: string; relation: string; mines: string; anniversaries: string; diaries: string }
    journal: { sessionTitle: string; text: string }
  }>
  TAVERN_FREE_SESSION: { title: string; userReply: string }
  TAVERN_RUN: {
    title: string
    rulePack: string
    seed: number
    scenario: RunScenario
    scene: { place: string; time: string; present: string[]; description: string }
    companions: Array<{ charName: string; stance: string; knows: string[]; canHelp: boolean }>
    clues: Array<{ id: string; text: string; source: RunClueSource; acquired: boolean }>
    secrets: RunSecret[]
    endings: RunEnding[]
    clocks: RunClock[]
    agendas: RunAgenda[]
    facts: RunFact[]
    openingAction: { text: string; kind: RunActionKind; difficulty: number; roll: number; outcome: RunOutcome; consequence: string }
    kpOpening: string
  }
}

export interface DemoExtrasContext {
  projectId: string
  chapters: Chapter[]
  charByName: Record<string, CardRecord>
  plotSession: TavernSession | null
  now: number
}

function makeSnippetWindow(text: string, quote: string): { offset: number; prefix: string; suffix: string } {
  const idx = quote ? text.indexOf(quote) : -1
  if (idx < 0) return { offset: 0, prefix: '', suffix: '' }
  return {
    offset: idx,
    prefix: text.slice(Math.max(0, idx - 12), idx),
    suffix: text.slice(idx + quote.length, idx + quote.length + 12),
  }
}

/** 仅在无 IndexedDB 报错时静默跳过，避免破坏 Node 测试环境 */
async function seedKnowledgeDocs(projectId: string, docs: SeedExtrasJson['KB_DOCS']): Promise<void> {
  if (typeof indexedDB === 'undefined') return
  const kb = await import('@/lib/search/knowledgeBase')
  const existing = await kb.listDocs(projectId)
  const existingTitles = new Set(existing.map(d => d.title))
  for (const d of docs) {
    if (existingTitles.has(d.title)) continue
    await kb.importDoc({
      projectId,
      title: d.title,
      text: d.text,
      sourceType: d.sourceType,
      tags: d.tags,
      source: d.source,
      note: d.note,
      enabled: d.enabled,
    })
  }
}

export async function seedDemoExtras(ctx: DemoExtrasContext): Promise<void> {
  const raw = await import('@/data/seedExtras.json')
  const data = (raw.default ?? raw) as unknown as SeedExtrasJson
  const { projectId, chapters, charByName, plotSession, now } = ctx

  // 1) 主地图预置图钉（写入 geomaps 隐藏列「地点图钉」，JSON 契约与 geoMapPins.ts 一致）
  try {
    const geoMaps = await db.getTableRows('geomaps')
    const mainMap = geoMaps.find(m => m.data['名称'] === '苍澜大陆·总图') ?? geoMaps[0]
    if (mainMap) {
      const geoRows = await db.getTableRows('geography')
      const geoIdByName = new Map(geoRows.map(r => [r.data['名称'] ?? '', r.id]))
      const pins = data.MAP_PINS.map(p => ({
        id: p.id,
        ...(p.geoName && geoIdByName.get(p.geoName) ? { geoId: geoIdByName.get(p.geoName) } : {}),
        name: p.name,
        x: p.x,
        y: p.y,
        kind: p.kind ?? 'default',
      }))
      await db.saveTableRow({
        ...mainMap,
        data: { ...mainMap.data, '地点图钉': JSON.stringify({ v: 1, pins }) },
      })
    }
  } catch (e) { console.warn('[seedExtras] 地图图钉播种失败：', e) }

  // 2) 创作轨迹快照（CH1 与 CH30 各 2 份历史快照，打开「创作轨迹」即有版本曲线与对比）
  try {
    for (const idx of [0, 29]) {
      const ch = chapters[idx]
      if (!ch) continue
      const halfLen = Math.max(200, Math.floor(ch.content.length * 0.7))
      await db.createSnapshot(
        { ...ch, content: ch.content.slice(0, halfLen) },
        'auto',
      )
      await db.createSnapshot(
        ch,
        'manual-named',
        undefined,
        { label: `示范定稿（第${idx + 1}章）`, note: '示范项目初始保存版本，用于创作轨迹对比验收。' },
      )
    }
  } catch (e) { console.warn('[seedExtras] 创作轨迹快照播种失败：', e) }

  // 3) 段落批注（CH1 / CH30）
  try {
    for (const spec of data.CHAPTER_NOTES) {
      const ch = chapters[spec.chapterIndex]
      if (!ch) continue
      const anchor = makeSnippetWindow(ch.content, spec.quote)
      const doc: ChapterNotesDoc = {
        schema: 1,
        notes: [{
          id: uid(),
          projectId,
          chapterId: ch.id,
          category: spec.category,
          body: spec.body,
          quote: spec.quote,
          prefix: anchor.prefix,
          suffix: anchor.suffix,
          offset: anchor.offset,
          createdAt: now,
          resolved: false,
        }],
        updatedAt: now,
      }
      await db.setSetting(chapterNotesKey(ch.id), doc)
    }
  } catch (e) { console.warn('[seedExtras] 段落批注播种失败：', e) }

  // 4) 场景节拍（CH1 / CH30）
  try {
    for (const spec of data.CHAPTER_BEATS) {
      const ch = chapters[spec.chapterIndex]
      if (!ch) continue
      const doc: ChapterBeatsDoc = {
        schema: 1,
        beats: spec.beats.map(b => ({
          id: uid(),
          projectId,
          chapterId: ch.id,
          text: b.text,
          done: b.done,
          createdAt: now,
        })),
        updatedAt: now,
      }
      await db.setSetting(chapterBeatsKey(ch.id), doc)
    }
  } catch (e) { console.warn('[seedExtras] 场景节拍播种失败：', e) }

  // 5) 我的参考资料（KB 2.0）
  try {
    await seedKnowledgeDocs(projectId, data.KB_DOCS)
  } catch (e) { console.warn('[seedExtras] 参考资料播种失败：', e) }

  // 6) 世界引擎（跨项目幂等复用；仅当同名示范世界包不存在时抽取并封存 v1）
  let worldRef: RunWorldRef | undefined
  try {
    const existingWorlds = await db.listWorlds()
    let world = existingWorlds.find(w => w.name === '苍澜大陆（示范）') ?? null
    if (!world) {
      const draft = await createWorldFromCurrentProject('苍澜大陆（示范）', '吞天神脉（示范）')
      world = (await freezeWorld(draft.id, '示范项目初始封存版')) ?? draft
    }
    const latestVer = world.versions.reduce((m, v) => Math.max(m, v.v ?? 0), 0)
    worldRef = { worldId: world.id, version: latestVer, worldName: world.name }
  } catch (e) { console.warn('[seedExtras] 世界引擎播种失败：', e) }

  // 7) 推演报告（挂接示范剧情推演会话，回填真实 targetRecordId 供点击跳转验收）
  if (plotSession) {
    try {
      const tavernStore = await import('@/lib/tavern/store')
      const foreshadowRows = await db.getTableRows('foreshadow')
      const findings: TavernFinding[] = data.TAVERN_REPORT.findings.map(f => {
        let targetRecordId: string | undefined
        if (f.targetTabId === 'char-secondary' && f.targetLabel && charByName[f.targetLabel]) {
          targetRecordId = charByName[f.targetLabel].id
        } else if (f.targetTabId === 'foreshadow' && f.targetLabel) {
          const hit = foreshadowRows.find(r => Object.values(r.data).some(v => String(v ?? '').includes(f.targetLabel)))
          if (hit) targetRecordId = hit.id
        }
        return {
          id: uid(),
          level: f.level,
          targetTabId: f.targetTabId,
          ...(targetRecordId ? { targetRecordId } : {}),
          ...(f.targetLabel ? { targetLabel: f.targetLabel } : {}),
          detail: f.detail,
          ...(f.suggestion ? { suggestion: f.suggestion } : {}),
        }
      })
      await tavernStore.saveReport({
        id: uid(),
        projectId,
        sessionId: plotSession.id,
        sessionTitle: plotSession.title,
        anchorChapterId: plotSession.anchorChapterId,
        anchorChapterLabel: plotSession.anchorChapterLabel,
        cast: plotSession.cast,
        mode: plotSession.mode,
        overview: data.TAVERN_REPORT.overview,
        findings,
        createdAt: now,
      })
    } catch (e) { console.warn('[seedExtras] 推演报告播种失败：', e) }
  }

  // 8) 酒馆故事 / 剧本 / 自由角色卡（记忆与日记）/ 自由对话（全局幂等，绝不覆盖用户改过或改名的卡）
  try {
    const tavernStore = await import('@/lib/tavern/store')
    const storyMod = await import('@/lib/tavern/story')
    const scriptMod = await import('@/lib/tavern/script')

    const existingStories = await storyMod.listStories()
    let storyIdx = existingStories.find(s => s.name === data.TAVERN_STORY.name)
    let story = storyIdx ? await storyMod.getStory(storyIdx.id) : null
    if (!story) {
      story = await storyMod.saveStory({
        id: '',
        name: data.TAVERN_STORY.name,
        setting: data.TAVERN_STORY.setting,
        entries: data.TAVERN_STORY.entries,
        draftedAt: 0,
        createdAt: now,
        updatedAt: now,
      })
      storyIdx = { id: story.id, name: story.name, settingBrief: '', updatedAt: now }
    }

    const existingScripts = await scriptMod.listScriptsByStory(story.id)
    let firstScript = existingScripts[0] ? await scriptMod.getScript(existingScripts[0].id) : null
    for (const sc of data.TAVERN_SCRIPTS) {
      const hit = existingScripts.find(x => x.name === sc.name)
      if (hit) {
        if (!firstScript) firstScript = await scriptMod.getScript(hit.id)
        continue
      }
      const saved = await scriptMod.saveScript({
        id: '',
        storyId: story.id,
        name: sc.name,
        situation: sc.situation,
        opening: sc.opening,
        playerRole: sc.playerRole,
        goal: sc.goal,
        taboo: sc.taboo,
        draftedAt: 0,
        createdAt: now,
        updatedAt: now,
      })
      if (!firstScript) firstScript = saved
    }

    // 自由角色卡：按 seededFrom 判重，已存在（含被用户改名或修改内容）则原样跳过，绝不覆盖
    const existingCharIdx = await tavernStore.listFreeChars()
    const existingFullChars = (await Promise.all(existingCharIdx.map(x => tavernStore.getFreeChar(x.id))))
      .filter((x): x is FreeCharacter => x !== null)
    const demoChars: FreeCharacter[] = []
    for (const spec of data.TAVERN_FREE_CHARS) {
      const already = existingFullChars.find(c => c.seededFrom === spec.seededFrom || c.name === spec.name)
      if (already) {
        demoChars.push(already)
        continue
      }
      const created = await tavernStore.createFreeChar({
        storyId: story.id,
        name: spec.name,
        world: spec.world,
        profile: spec.profile,
        conduct: spec.conduct,
        examples: spec.examples,
        seededFrom: spec.seededFrom,
      })
      await tavernStore.saveMemory({
        charId: created.id,
        ...spec.memory,
        updatedAt: now,
      })
      await tavernStore.appendJournalEntry(created.id, {
        id: uid(),
        at: now,
        sessionId: 'demo-free-seed',
        sessionTitle: spec.journal.sessionTitle,
        cast: ['你', spec.name],
        text: spec.journal.text,
      })
      demoChars.push(created)
    }

    // 自由对话会话：仅当不存在同名示范会话时创建 1 场
    const existingFreeSessions = await tavernStore.listFreeSessions()
    const hasDemoSession = existingFreeSessions.some(s => s.title === data.TAVERN_FREE_SESSION.title)
    if (!hasDemoSession && demoChars.length > 0) {
      const freeSess = await tavernStore.createFreeSession(
        [demoChars[0].id],
        data.TAVERN_FREE_SESSION.title,
        { providerId: '' },
        {},
        undefined,
        story.id,
      )
      const openingMsg = firstScript?.opening
        ? [{ id: uid(), role: 'assistant' as const, content: firstScript.opening, at: now, speakerId: demoChars[0].id, speakerName: demoChars[0].name }]
        : []
      const userMsg = { id: uid(), role: 'user' as const, content: data.TAVERN_FREE_SESSION.userReply, at: now + 1000 }
      const vars = emptyVars()
      vars.values = { affection: 42, trust: 58, mood: '警惕中带着默契', place: '望剑城外驿栈' }
      await tavernStore.saveFreeSession({
        ...freeSess,
        messages: [...openingMsg, userMsg],
        storySetting: storyMod.snapshotStorySetting(story),
        ...(firstScript ? { scriptId: firstScript.id, script: scriptMod.snapshotOf(firstScript) } : {}),
        vars,
      })
    }
  } catch (e) { console.warn('[seedExtras] 自由对话/故事/剧本播种失败：', e) }

  // 9) 跑团互动 4.0 示范局（项目级；含场景卡 / 时钟 / 议程 / 事实 / 线索 / 秘密 / 结局 / 检查点存档）
  try {
    const r = data.TAVERN_RUN
    const baseRun = newRun(r.title, { providerId: '' }, {})
    const runWithState = {
      ...baseRun,
      ...(worldRef ? { worldRef } : {}),
      rulePack: r.rulePack,
      seed: r.seed,
      scenario: r.scenario,
      scene: r.scene,
      companions: r.companions.map(c => ({
        charId: charByName[c.charName]?.id ?? uid(),
        name: c.charName,
        stance: c.stance,
        knows: [...c.knows],
        canHelp: c.canHelp,
      })),
      clues: r.clues.map((c): RunClue => ({
        id: c.id,
        text: c.text,
        source: c.source,
        acquired: c.acquired,
        at: c.acquired ? now : 0,
      })),
      secrets: r.secrets.map(s => ({ ...s })),
      endings: r.endings.map(e => ({ ...e })),
      clocks: r.clocks.map(c => ({ ...c })),
      agendas: r.agendas.map(a => ({ ...a })),
      facts: r.facts.map(f => ({ ...f })),
      actions: [{
        id: uid(),
        at: now,
        text: r.openingAction.text,
        kind: r.openingAction.kind,
        difficulty: r.openingAction.difficulty,
        roll: r.openingAction.roll,
        outcome: r.openingAction.outcome,
        consequence: r.openingAction.consequence,
      }],
      messages: [
        { id: uid(), role: 'user' as const, content: r.openingAction.text, at: now },
        { id: uid(), role: 'assistant' as const, content: r.kpOpening, at: now + 1000 },
      ],
    }
    const withCheckpoint = addRunCheckpoint(runWithState, '第 1 档 · 水门初查后')
    await saveRun(withCheckpoint)
  } catch (e) { console.warn('[seedExtras] 示范跑团局播种失败：', e) }
}
