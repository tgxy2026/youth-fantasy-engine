/**
 * M2｜酒馆模式 SWAP 上下文调度 + 「试演 → 节拍草稿」闭环单测（4.1.4）
 */
import * as db from '../src/lib/db'
import { buildSwapMultiCharRule } from '../src/lib/tavern/prompt'
import { buildFreeSystem } from '../src/lib/tavern/engineFree'
import { buildPlotSystem } from '../src/lib/tavern/enginePlot'
import {
  applyRehearsalBeatsToChapter,
  extractRehearsalBeats,
  toPlannedSceneBeats,
} from '../src/lib/tavern/rehearsalToBeats'
import { loadChapterBeats } from '../src/lib/editor/chapterBeats'
import type { FreeCharacter, FreeSession, TavernMessage, TavernSession } from '../src/lib/tavern/types'
import { DEFAULT_TAVERN_SETTINGS } from '../src/lib/tavern/settings'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

function makeChar(id: string, name: string, tag: string): FreeCharacter {
  const longBio = `${name}的详细背景设定：${'常年行走江湖，精通剑道与阵法，性格深沉果决，绝不轻易暴露底牌。'.repeat(12)}`
  return {
    id,
    name,
    storyId: '',
    world: longBio,
    profile: {
      externals: '',
      core: `${tag}核心人物，冷静克制，说话带刺`,
      speech: '',
      relations: '',
      cannot: '',
      knowledge: longBio,
    },
    conduct: { perspective: '', bottomLine: '', paceLock: '', rating: '' },
    examples: `（抬眼看了对方一眼）\n「${name}从不做亏本买卖。」`,
    createdAt: 1,
    updatedAt: 1,
  }
}

async function main() {
  // ---------- ① buildSwapMultiCharRule 模板校验 ----------
  const rule = buildSwapMultiCharRule(
    '林深',
    [
      { name: '洛清欢', brief: '剑宗首席', relation: '师姐', talkBand: '适中' },
      { name: '沈墨', brief: '天机阁暗探', talkBand: '寡言' },
    ],
    { userName: '苏念', silentNames: ['老掌柜'] },
  )
  ok('① SWAP 规则含聚焦轮转标题、当前发言者、其余在场轻量名片与静音声明',
    rule.includes('〖发言规则 · 聚焦轮转（SWAP）〗')
    && rule.includes('本回合轮到「林深」发言')
    && rule.includes('洛清欢（剑宗首席 · 师姐 · 适中）')
    && rule.includes('还有 1 人在场但**这一场不开口**：老掌柜'),
    rule)

  // ---------- ② 自由对话 5 人同场：SWAP 模式 prompt 显著小于 full 模式，且静音角色不占人设 ----------
  const chars = [
    makeChar('c1', '林深', '剑修'),
    makeChar('c2', '洛清欢', '宗主'),
    makeChar('c3', '沈墨', '情报'),
    makeChar('c4', '顾长风', '散修'),
    makeChar('c5', '老掌柜', '静音旁观'),
  ]
  const baseSession: FreeSession = {
    id: 'fs-swap-1',
    title: '客栈群戏',
    charIds: chars.map(c => c.id),
    messages: [],
    model: { providerId: '' },
    params: {},
    muted: ['c5'],
    createdAt: 1,
    updatedAt: 1,
    lastActiveAt: 1,
  }
  const fullRes = await buildFreeSystem({ ...baseSession }, chars, DEFAULT_TAVERN_SETTINGS, { skipRecall: true })
  const swapRes = await buildFreeSystem(
    { ...baseSession, castContextMode: 'swap' },
    chars,
    DEFAULT_TAVERN_SETTINGS,
    { skipRecall: true, speakerId: 'c2' },
  )
  ok('② 默认缺省为 full 模式（包含全部 4 名未静音角色完整卡）',
    fullRes.system.includes('〖角色卡 · 林深〗')
    && fullRes.system.includes('〖角色卡 · 洛清欢〗')
    && fullRes.system.includes('〖角色卡 · 顾长风〗'))
  ok('② SWAP 模式仅注入当前发言者完整卡，角色设定层字符数显著低于 full（省 50%+）',
    swapRes.system.includes('〖角色卡 · 洛清欢〗')
    && !swapRes.system.includes('〖角色卡 · 林深〗')
    && !swapRes.system.includes('〖角色卡 · 顾长风〗')
    && swapRes.system.includes('〖发言规则 · 聚焦轮转（SWAP）〗')
    && swapRes.settingChars < fullRes.settingChars * 0.55,
    `fullSetting=${fullRes.settingChars} swapSetting=${swapRes.settingChars}`)
  ok('② 静音角色仅列名于在场不出声，绝不占完整人设 token',
    !swapRes.system.includes('〖角色卡 · 老掌柜〗') && swapRes.system.includes('老掌柜'))

  // ---------- ③ 剧情推演 SWAP 模式 ----------
  const proj = await db.createProject('酒馆SWAP测书', '玄幻', '测试')
  db.setCurrentProject(proj.id)
  const plotSession: TavernSession = {
    id: 'ps-swap-1',
    title: '山门对峙',
    mode: 'immersive',
    anchorChapterId: '',
    anchorChapterLabel: '',
    cast: [
      { tabId: 'char-main', cardId: 'a1', name: '林深', role: 'ai' },
      { tabId: 'char-main', cardId: 'a2', name: '洛清欢', role: 'ai' },
      { tabId: 'char-main', cardId: 'a3', name: '沈墨', role: 'ai' },
      { tabId: 'char-main', cardId: 's1', name: '老掌柜', role: 'silent' },
    ],
    scene: { place: '山门', time: '黄昏', present: ['林深', '洛清欢'], description: '雨前对峙' },
    messages: [],
    model: { providerId: '' },
    params: {},
    castContextMode: 'swap',
    createdAt: 1,
    updatedAt: 1,
  }
  const plotRes = await buildPlotSystem(plotSession, DEFAULT_TAVERN_SETTINGS, 32000, { speakNextId: 'a2' })
  ok('③ 剧情推演 SWAP 模式输出聚焦轮转规则并指定洛清欢发言',
    plotRes.system.includes('〖发言规则 · 聚焦轮转（SWAP）〗')
    && plotRes.system.includes('本回合轮到「洛清欢」发言')
    && plotRes.system.includes('老掌柜'))

  // ---------- ④ 试演转节拍草稿（不破坏原章正文与细纲） ----------
  await db.saveChapter({
    id: 'ch-rehearsal-1',
    projectId: proj.id,
    volumeId: '',
    order: 1,
    title: '第一章 雨夜客栈',
    content: '原有正文内容绝不能被覆盖。',
    summary: '原有细纲摘要绝不能被覆盖。',
    status: '草稿',
    wordCount: 13,
    createdAt: 1,
    updatedAt: 1,
  })
  const msgs: TavernMessage[] = [
    { id: 'm1', role: 'system', content: '系统消息应跳过', at: 1 },
    { id: 'm2', role: 'user', content: '推门走进客栈，把佩剑拍在桌上质问幕后黑手。', at: 2 },
    { id: 'm3', role: 'assistant', speakerId: 'c1', content: '（指节轻叩桌面）你来得比约定的晚了一炷香。', at: 3 },
    { id: 'm4', role: 'assistant', speakerId: 'c2', content: '隐藏消息不该进入节拍', hidden: true, at: 4 },
    { id: 'm5', role: 'assistant', speakerId: 'c2', content: '窗外瓦片轻响，有人在屋顶偷听我们的对话。', at: 5 },
  ]
  const beats = extractRehearsalBeats(msgs, { speakerNames: { c1: '林深', c2: '洛清欢' } })
  const planned = toPlannedSceneBeats(beats, 2400)
  ok('④ 提炼试演节拍自动跳过 system 与 hidden 消息，并兼容 planSceneBeats',
    beats.length === 3 && !beats.some(b => b.includes('隐藏消息')) && planned.length >= 2,
    JSON.stringify(beats))

  await applyRehearsalBeatsToChapter(proj.id, 'ch-rehearsal-1', [beats[0]], 'replace')
  await applyRehearsalBeatsToChapter(proj.id, 'ch-rehearsal-1', [beats[1], beats[2]], 'append')
  const loadedBeats = await loadChapterBeats(proj.id, 'ch-rehearsal-1')
  const chAfter = (await db.getAllChapters()).find(c => c.id === 'ch-rehearsal-1')
  ok('④ 写入节拍草稿支持 replace / append 且不触碰原章正文与摘要',
    loadedBeats.beats.length === 3
    && chAfter?.content === '原有正文内容绝不能被覆盖。'
    && chAfter?.summary === '原有细纲摘要绝不能被覆盖。')

  console.log(`\ntavernSwapBeats: ${pass} passed, ${fail} failed`)
  if (fail > 0) process.exit(1)
}

main().catch(e => { console.error(e); process.exit(1) })
