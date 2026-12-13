// 3.9.2 · Phase A/B/C：码字速度、行内实体、最近章节、批注重定位、废稿、节拍、遥测、离线取名与斜杠触发
import { computeGoalProgress, computeWordsPerHour, createSpeedTracker, estimateReadingMinutes, recordWordSample } from '@/lib/editor/writingSpeed'
import { findEntityAtOffset } from '@/lib/editor/entityAtCaret'
import { pickAdjacentRecentChapter, pruneRecentChapters, pushRecentChapter } from '@/lib/editor/recentChapters'
import { buildChapterNote, locateChapterNote, normalizeChapterNotesDoc } from '@/lib/editor/chapterNotes'
import { buildScratchpadClip, normalizeScratchpadDoc } from '@/lib/editor/chapterScratchpad'
import { normalizeChapterBeatsDoc, splitOutlineToBeats } from '@/lib/editor/chapterBeats'
import { computeProseTelemetry, parseBadHabitWords } from '@/lib/editor/proseTelemetry'
import { generateOfflineNames } from '@/lib/editor/offlineNameGen'
import { detectSlashCommand, filterSlashCommands } from '@/lib/editor/slashCore'
import { runSerializedForKey } from '@/lib/editor/chapterKvStore'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

// ---------- 1. writingSpeed ----------
{
  let st = createSpeedTracker()
  st = recordWordSample(st, 100, 0)
  st = recordWordSample(st, 200, 60_000)
  ok('10 分钟活跃窗口时速计算正确（100字/分=6000字/时）', computeWordsPerHour(st, 60_000) === 6000)
  ok('目标进度与阅读时长计算正确', computeGoalProgress(1500, 3000).pct === 50 && estimateReadingMinutes(900) === 2)

  // 切章首样初始化后立即输入即可累计净增与时速
  let initTracker = recordWordSample(createSpeedTracker(), 1200, 1000)
  initTracker = recordWordSample(initTracker, 1260, 61_000)
  ok('切章初始字数基线立即可计入净增与时速',
    initTracker.sessionNetWords === 60 && computeWordsPerHour(initTracker, 61_000) === 3600,
    JSON.stringify({ net: initTracker.sessionNetWords, wph: computeWordsPerHour(initTracker, 61_000) }))
}

// ---------- 2. entityAtCaret ----------
{
  const refs = [
    { name: '林尘', type: 'character' as const, tabId: 'char-main', ref: { kind: 'card' as const, projectId: 'p1', tabId: 'char-main', id: 'c1' } },
    { name: '林尘雪', type: 'character' as const, tabId: 'char-main', ref: { kind: 'card' as const, projectId: 'p1', tabId: 'char-main', id: 'c2' } },
  ]
  const hit = findEntityAtOffset('此时林尘雪拔剑', 3, refs)
  ok('findEntityAtOffset 优先命中更长实体名', hit?.matchedText === '林尘雪', JSON.stringify(hit))
}

// ---------- 3. recentChapters ----------
{
  let list = pushRecentChapter([], 'c1', 1)
  list = pushRecentChapter(list, 'c2', 2)
  list = pushRecentChapter(list, 'c3', 3)
  list = pushRecentChapter(list, 'c1', 4)
  ok('最近章节去重并置顶', list.map(x => x.chapterId).join(',') === 'c1,c3,c2')
  ok('pickAdjacentRecentChapter 切回上一章', pickAdjacentRecentChapter(list, 'c1', 1) === 'c3')
  ok('pruneRecentChapters 清除已删章节', pruneRecentChapters(list, new Set(['c1', 'c2'])).length === 2)
}

// ---------- 4. chapterNotes 三段退避重定位 + 跨项目隔离 ----------
{
  const origin = '清晨的微风拂过院落。林尘握紧袖中玉佩，缓缓推开木门。'
  const idx = origin.indexOf('玉佩')
  const note = buildChapterNote({
    projectId: 'p1', chapterId: 'ch1', text: origin,
    start: idx, end: idx + 2, category: 'foreshadow', body: '玉佩伏笔',
  })
  ok('原位精确命中 exact', locateChapterNote(note, origin).status === 'exact')

  const shifted = '前文补写了一大段描写。' + origin
  const loc2 = locateChapterNote(note, shifted)
  ok('前文增字后通过上下文窗口 reanchored',
    loc2.status === 'reanchored' && shifted.slice(loc2.offset, loc2.offset + 2) === '玉佩', JSON.stringify(loc2))

  const rewritten = '这段剧情已经被完全重写，没有任何旧物品。'
  ok('原文彻底删改时诚实标为 orphaned', locateChapterNote(note, rewritten).status === 'orphaned')

  const cross = normalizeChapterNotesDoc({ schema: 1, notes: [note] }, 'p2')
  ok('批注按 projectId 严格防串', cross.notes.length === 0)

  // 长选区（>120 字）被 quote 截断时，suffix 必须紧接 quoteEnd 而不是原 end（否则前缀+引文+后缀有空洞）
  const longBody = '前序。' + '甲'.repeat(160) + '后接独一无二尾巴'
  const longNote = buildChapterNote({
    projectId: 'p1', chapterId: 'ch1', text: longBody,
    start: 3, end: 163, category: 'memo', body: '长选区备注',
  })
  const longTail = longBody.slice(3 + 120, 3 + 120 + 24)
  const shiftedLong = '前置插段：' + longBody + '，中间补充甲字，再后段复现：' + '甲'.repeat(120)
  const locLong = locateChapterNote(longNote, shiftedLong)
  ok('长选区（>120字）suffix 紧接引文末尾并可准确重锚定',
    longNote.suffix === longTail && locLong.status === 'reanchored' && locLong.offset === '前置插段：'.length + 3,
    JSON.stringify({ suffix: longNote.suffix, longTail, locLong }))
}

// ---------- 5. chapterScratchpad & chapterBeats ----------
{
  const clip = buildScratchpadClip('p1', 'ch1', '删掉但舍不得的描写')
  ok('废稿按 projectId 隔离', normalizeScratchpadDoc({ schema: 1, clips: [clip] }, 'p1').clips.length === 1
    && normalizeScratchpadDoc({ schema: 1, clips: [clip] }, 'p2').clips.length === 0)

  const beats = splitOutlineToBeats('p1', 'ch1', ['1. 主角进入秘境\n2. 遭遇守卫阻拦\n- 夺取灵药撤离'])
  ok('细纲拆入场景节拍自动去除编号前缀', beats.length === 3 && beats[0].text === '主角进入秘境')
  ok('节拍按 projectId 隔离', normalizeChapterBeatsDoc({ schema: 1, beats }, 'p2').beats.length === 0)
}

// ---------- 6. proseTelemetry ----------
{
  const habits = parseBadHabitWords('高频词：“顿时”、瞬间')
  ok('parseBadHabitWords 抽取引号词与顿号词', habits.includes('顿时') && habits.includes('瞬间'))
  const sample = '“你终于来了。”林尘顿时停步...\n' + '字'.repeat(190)
  const tel = computeProseTelemetry(sample, { longParaLimit: 180, badHabits: habits })
  ok('遥测统计对话占比、超长段与坏习惯词',
    tel.dialogueRatio > 0 && tel.longParagraphs.length === 1 && tel.habitHits.some(h => h.word === '顿时') && tel.habitHits.some(h => h.word === '...'),
    JSON.stringify({ r: tel.dialogueRatio, lp: tel.longParagraphs.length, hh: tel.habitHits.map(h => h.word) }))

  // #8: 支持 ASCII 直引号与直角双引号『…』，并过滤短于 4 字且无标点的强调词
  const asciiSample = '"哥！哥！"\n陈渊抬头看着"青岚宗"三个金字，又听妹妹低声说："瑶瑶，一会儿不管台上喊出什么字眼，你都别哭，听见没？"\n『这就开始了。』'
  const asciiTel = computeProseTelemetry(asciiSample)
  const emphasizedOnly = computeProseTelemetry('牌匾上刻着"青岚宗"三个大字。')
  ok('遥测支持 ASCII 直引号与直角双引号且过滤短强调词',
    asciiTel.dialogueRatio > 0 && asciiTel.dialogueChars > 20 && emphasizedOnly.dialogueChars === 0,
    JSON.stringify({ asciiTel, emphasizedOnly }))
}

// ---------- 7. offlineNameGen & slashCore ----------
{
  const names = generateOfflineNames({ genre: 'xuanhuan', category: 'person', count: 6, existingNames: new Set(['林尘']) })
  ok('离线取名生成 6 个不重复名称且避开已有名字', names.length === 6 && !names.includes('林尘'))

  ok('斜杠命令仅在行首或空白后触发',
    detectSlashCommand('/fp', 3, false)?.query === 'fp'
    && detectSlashCommand('正文 /qm', 7, false)?.query === 'qm'
    && detectSlashCommand('https://a.com', 13, false) === null
    && detectSlashCommand('/qm', 3, true) === null)
  ok('斜杠命令过滤支持拼音/关键词', filterSlashCommands([
    { id: 'namegen', label: '随手取名', hint: '生成', keywords: 'qm' },
    { id: 'split', label: '分屏', hint: '对照', keywords: 'fp' },
  ], 'qm').length === 1)
}

// ---------- 8. chapterKvStore 串行写队列防并发 ----------
async function testKvSerial() {
  const order: number[] = []
  await Promise.all([
    runSerializedForKey('test-k1', async () => {
      await new Promise(r => setTimeout(r, 15))
      order.push(1)
    }),
    runSerializedForKey('test-k1', async () => {
      order.push(2)
    }),
  ])
  ok('runSerializedForKey 严格按入队顺序串行执行', order.join(',') === '1,2', order.join(','))
}

testKvSerial().then(() => {
  console.log(`\n———— editorEnhancements：${pass} 通过 / ${fail} 失败 ————`)
  if (fail > 0) process.exitCode = 1
}).catch(e => {
  console.error(e)
  process.exitCode = 1
})
