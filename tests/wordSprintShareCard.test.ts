/**
 * M4｜番茄冲刺计时（Word Sprint）& 不泄密进度打卡分享卡单测（4.1.4）
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  computeSprintDelta,
  computeSprintRemainingMs,
  createSprintStartState,
  formatSprintClock,
  formatSprintFinishToast,
  pauseSprintState,
  resumeSprintState,
} from '../src/lib/app/wordSprint'
import {
  DEFAULT_SHARE_MOTTO,
  buildRecentHeatmap,
  computeWritingStreak,
  sanitizeShareCardPayload,
} from '../src/lib/dashboard/shareCardRenderer'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

// ---------- ① 番茄冲刺状态机 ----------
const t0 = 1_700_000_000_000
const running = createSprintStartState(25, 10_000, 800, t0)
ok('① 开始冲刺：25 分钟、记录起始字数与目标',
  running.status === 'running' && running.remainingMs === 25 * 60_000 && running.startWords === 10_000 && running.targetWords === 800)

const left1 = computeSprintRemainingMs(running, t0 + 5 * 60_000)
ok('① 5 分钟后剩余 20:00', left1 === 20 * 60_000 && formatSprintClock(left1) === '20:00')

const paused = pauseSprintState(running, t0 + 5 * 60_000)
ok('① 暂停后剩余时间冻结且恢复后继续计时',
  paused.status === 'paused' && computeSprintRemainingMs(paused, t0 + 15 * 60_000) === 20 * 60_000)
const resumed = resumeSprintState(paused, t0 + 15 * 60_000)
ok('① 恢复后按新起点扣减剩余时间',
  resumed.status === 'running' && computeSprintRemainingMs(resumed, t0 + 16 * 60_000) === 19 * 60_000)

ok('① 本轮净增与达标提示文案准确',
  computeSprintDelta(running, 10_850) === 850
  && formatSprintFinishToast(25, 850, 800) === '本轮冲刺完成！25 分钟净增 850 字。达成目标啦！'
  && formatSprintFinishToast(15, 320, 800) === '本轮冲刺完成！15 分钟净增 320 字。')

// ---------- ② 进度打卡分享卡：白名单零泄密 + 连续天数 + 12 周热力图 ----------
const dirtyInput = {
  bookTitle: '吞天神脉',
  tagLabel: '玄幻',
  dateLabel: '2026-12-27',
  todayWords: 3200,
  totalWords: 125000,
  streakDays: 7,
  heatmap: [1000, -50, 2500],
  motto: '',
  // 模拟恶意/误传正文与密钥字段：绝不允许进入白名单输出
  chapterContent: 'SECRET_PROSE_绝不该出现在分享卡',
  apiKey: 'sk-secret-key-9999999999',
} as unknown as Parameters<typeof sanitizeShareCardPayload>[0]

const clean = sanitizeShareCardPayload(dirtyInput)
const serialized = JSON.stringify(clean)
ok('🔴 ② 分享卡严格白名单：不透传正文与密钥，空座右铭回退默认值，热力图定长 84 格且负值归 0',
  !serialized.includes('SECRET_PROSE')
  && !serialized.includes('sk-secret-key')
  && clean.motto === DEFAULT_SHARE_MOTTO
  && clean.heatmap.length === 84
  && clean.heatmap[1] === 0
  && clean.heatmap[2] === 2500)

const stats = [
  { date: '2026-12-27', words: 2100 },
  { date: '2026-12-26', words: 1800 },
  { date: '2026-12-25', words: 1500 },
  { date: '2026-12-23', words: 900 },
]
ok('② 连续打卡天数按本地日期准确计算（断档即停）', computeWritingStreak(stats, '2026-12-27') === 3)
const hm = buildRecentHeatmap(stats, '2026-12-27')
ok('② 84 天热力图末格为今日字数', hm.length === 84 && hm[83] === 2100 && hm[82] === 1800 && hm[80] === 0)

// 静态契约：Dashboard 懒加载 ShareCardDialog（守住首屏体积基线）
const dashSrc = fs.readFileSync(path.resolve('src/components/app/Dashboard.tsx'), 'utf8')
ok('② Dashboard 懒加载 ShareCardDialog 并接入 WordSprintBar',
  dashSrc.includes("import('@/components/app/ShareCardDialog')") && dashSrc.includes('<WordSprintBar'))

console.log(`\nwordSprintShareCard: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exit(1)
