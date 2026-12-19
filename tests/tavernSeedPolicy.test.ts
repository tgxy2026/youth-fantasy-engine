// ============ 出厂示范项目 · 酒馆与跑团幂等播种策略（2026-12-19 依主人指示升级）============
//
// 两条纪律必须同时守住：
//   ① **建示范项目开箱可验收** —— 幂等播入示范故事（1）、剧本（2）、自由角色卡（2，含记忆与日记）、
//      自由对话会话（1）、跑团示范局（1，含场景卡/时钟/议程/事实/检查点）、推演报告（1）与世界包（v1）。
//   ② **重建绝不覆盖用户数据** —— 已有自建卡、改过内容的示范卡、以及改名后的老卡（按 `seededFrom`
//      溯源匹配）一律原封不动保留，不覆盖、不删、不重复创建。
import * as db from '../src/lib/db'
import * as store from '../src/lib/tavern/store'
import * as storyMod from '../src/lib/tavern/story'
import * as scriptMod from '../src/lib/tavern/script'
import * as runStore from '../src/lib/run/store'
import { __resetMockStores } from './mock-memory'
import { createDemoProject } from '../src/lib/app/seedData'
import { emptyFreeCharacter } from '../src/lib/tavern/types'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

async function main() {
  __resetMockStores()

  // ---------- ① 空库建示范项目：开箱即有酒馆/跑团/报告/世界包 ----------
  await createDemoProject()
  const stories = await storyMod.listStories()
  const demoStory = stories.find(s => s.name === '苍澜异闻录（示范）')
  ok('建示范项目播入示范故事', Boolean(demoStory), `实际 ${stories.length} 个`)
  const scripts = demoStory ? await scriptMod.listScriptsByStory(demoStory.id) : []
  ok('示范故事下播入 2 份示范剧本', scripts.length === 2, `实际 ${scripts.length} 份`)

  const chars = await store.listFreeChars()
  ok('播入 2 张示范自由角色卡', chars.length === 2, `实际 ${chars.length} 张`)
  const firstChar = chars[0] ? await store.getFreeChar(chars[0].id) : null
  const firstMem = firstChar ? await store.getMemory(firstChar.id) : null
  const firstJournal = firstChar ? await store.getJournal(firstChar.id) : null
  ok('示范自由角色卡含长期记忆与场记日记',
    Boolean(firstMem?.longTerm.trim()) && (firstJournal?.entries.length ?? 0) >= 1)

  const freeSessions = await store.listFreeSessions()
  ok('播入 1 场示范自由对话会话', freeSessions.length === 1, `实际 ${freeSessions.length} 场`)
  const demoFree = freeSessions[0] ? await store.getFreeSession(freeSessions[0].id) : null
  ok('示范自由对话含故事快照、剧本快照、开场消息与数值',
    Boolean(demoFree?.storySetting?.name)
    && Boolean(demoFree?.script?.name)
    && (demoFree?.messages?.length ?? 0) >= 2
    && Boolean(demoFree?.vars?.values))

  const runs = await runStore.listRuns()
  ok('播入 1 局 4.0 示范跑团局', runs.length === 1, `实际 ${runs.length} 局`)
  const demoRun = runs[0] ? await runStore.getRun(runs[0].id) : null
  ok('示范跑团局含场景卡/时钟/议程/事实/线索/检查点',
    Boolean(demoRun?.scenario?.title)
    && (demoRun?.clocks?.length ?? 0) >= 2
    && (demoRun?.agendas?.length ?? 0) >= 2
    && (demoRun?.facts?.length ?? 0) >= 2
    && (demoRun?.clues?.length ?? 0) >= 3
    && (demoRun?.checkpoints?.length ?? 0) >= 1
    && Boolean(demoRun?.worldRef?.worldId))

  const reports = await store.listReports()
  ok('播入 1 份示范推演报告', reports.length === 1, `实际 ${reports.length} 份`)

  const worlds = await db.listWorlds()
  ok('播入示范世界包且已封存 v1', worlds.length >= 1 && worlds.some(w => w.name === '苍澜大陆（示范）' && w.versions.length >= 1))

  // ---------- ② 幂等重建：用户自建/改动/改名的卡原封不动 ----------
  const mine = await store.createFreeChar({
    ...emptyFreeCharacter(), name: '我自己的卡', world: '我的手写世界观',
  })
  // 修改其中一张示范卡内容并改名，验证重建不覆盖、不按旧名重复播回
  const editedId = chars[0].id
  const editedBefore = await store.getFreeChar(editedId)
  if (editedBefore) {
    await store.saveFreeChar({ ...editedBefore, name: '改名后的示范卡', world: '作者亲手改过的内容' })
  }

  await createDemoProject()

  const afterChars = await store.listFreeChars()
  ok('重建示范项目后角色卡总数不膨胀（2 示范 + 1 自建 = 3）', afterChars.length === 3, `实际 ${afterChars.length} 张`)
  ok('自建卡内容未受影响', (await store.getFreeChar(mine.id))?.world === '我的手写世界观')
  ok('改名并修改后的示范卡不被覆盖或重复创建',
    (await store.getFreeChar(editedId))?.world === '作者亲手改过的内容'
    && (await store.getFreeChar(editedId))?.name === '改名后的示范卡')
  ok('故事与自由会话幂等不重复',
    (await storyMod.listStories()).length === 1
    && (await store.listFreeSessions()).length === 1
    && (await db.listWorlds()).filter(w => w.name === '苍澜大陆（示范）').length === 1)

  console.log(`\ntavernSeedPolicy: ${pass} passed, ${fail} failed`)
  if (fail > 0) process.exitCode = 1
}

main().catch(e => {
  console.log(`FAIL 未捕获异常: ${e && e.message ? e.message : e}`)
  process.exitCode = 1
})
