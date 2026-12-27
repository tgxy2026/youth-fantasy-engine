/**
 * M4｜不泄密「进度打卡分享卡」白名单清洗与 Canvas 绘制（4.1.4）
 *
 * 🔴 隐私铁律：仅渲染统计元数据（书名、题材标签、今日净增、累计万字、连续天数、12 周热力图、自定义座右铭），
 *    严禁渲染任何正文片段、人物设定或敏感信息。
 */
import type { DailyStat } from '@/lib/db'

export const DEFAULT_SHARE_MOTTO = '日拱一卒，笔耕不辍。'

export interface ShareCardPayload {
  bookTitle: string
  tagLabel: string
  dateLabel: string
  todayWords: number
  totalWords: number
  streakDays: number
  /** 最近 84 天（12 周 × 7 天）的每日字数数组 */
  heatmap: number[]
  motto: string
}

/** 严格白名单清洗：忽略任何非白名单字段，确保零正文或敏感信息透传 */
export function sanitizeShareCardPayload(raw: Partial<ShareCardPayload>): ShareCardPayload {
  const nonNegInt = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0)
  const bookTitle = typeof raw.bookTitle === 'string' && raw.bookTitle.trim()
    ? raw.bookTitle.trim().slice(0, 36)
    : '未命名作品'
  const tagLabel = typeof raw.tagLabel === 'string' ? raw.tagLabel.trim().slice(0, 20) : ''
  const dateLabel = typeof raw.dateLabel === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.dateLabel.trim())
    ? raw.dateLabel.trim()
    : new Date().toISOString().slice(0, 10)
  const motto = typeof raw.motto === 'string' && raw.motto.trim()
    ? raw.motto.trim().slice(0, 48)
    : DEFAULT_SHARE_MOTTO
  const srcHeat = Array.isArray(raw.heatmap) ? raw.heatmap : []
  const heatmap = Array.from({ length: 84 }, (_, i) => nonNegInt(srcHeat[i]))
  return {
    bookTitle,
    tagLabel,
    dateLabel,
    todayWords: nonNegInt(raw.todayWords),
    totalWords: nonNegInt(raw.totalWords),
    streakDays: nonNegInt(raw.streakDays),
    heatmap,
    motto,
  }
}

function shiftDayKey(baseYmd: string, offsetDays: number): string {
  const [y, m, d] = baseYmd.split('-').map(Number)
  const dt = new Date(y, (m || 1) - 1, (d || 1) + offsetDays)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`
}

/** 计算截至 todayKey 的连续打卡天数（若今日尚未码字则从昨日起算） */
export function computeWritingStreak(dailyStats: ReadonlyArray<Pick<DailyStat, 'date' | 'words'>>, todayStr: string): number {
  const map = new Map<string, number>()
  for (const d of dailyStats) {
    if (d.date && d.words > 0) map.set(d.date, (map.get(d.date) ?? 0) + d.words)
  }
  let streak = 0
  let offset = (map.get(todayStr) ?? 0) > 0 ? 0 : -1
  while (offset >= -3650) {
    const key = shiftDayKey(todayStr, offset)
    if ((map.get(key) ?? 0) > 0) {
      streak++
      offset--
    } else {
      break
    }
  }
  return streak
}

/** 构建最近 84 天（12 周 × 7 天）的每日字数数组（从旧到新） */
export function buildRecentHeatmap(dailyStats: ReadonlyArray<Pick<DailyStat, 'date' | 'words'>>, todayStr: string): number[] {
  const map = new Map<string, number>()
  for (const d of dailyStats) {
    if (d.date && d.words > 0) map.set(d.date, (map.get(d.date) ?? 0) + d.words)
  }
  const out: number[] = []
  for (let i = 83; i >= 0; i--) {
    const key = shiftDayKey(todayStr, -i)
    out.push(map.get(key) ?? 0)
  }
  return out
}

function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

/** 在 1080×608 画布上绘制标志性护眼抹茶绿风格打卡分享卡 */
export function renderShareCardToCanvas(canvas: HTMLCanvasElement, rawPayload: Partial<ShareCardPayload>): void {
  const p = sanitizeShareCardPayload(rawPayload)
  const W = 1080
  const H = 608
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  // 1) 低饱和护眼抹茶绿渐变底
  const bg = ctx.createLinearGradient(0, 0, W, H)
  bg.addColorStop(0, '#ddebd5')
  bg.addColorStop(1, '#c9dec0')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, W, H)

  // 2) 居中浅白圆角卡片
  drawRoundedRect(ctx, 44, 36, W - 88, H - 72, 26)
  ctx.fillStyle = 'rgba(252, 254, 250, 0.94)'
  ctx.fill()
  ctx.strokeStyle = 'rgba(43, 111, 71, 0.18)'
  ctx.lineWidth = 2
  ctx.stroke()

  // 3) 顶部角标与日期
  ctx.fillStyle = '#2b6f47'
  ctx.font = '600 18px "Microsoft YaHei", "PingFang SC", sans-serif'
  ctx.fillText('青春幻想引擎 · 写作打卡', 88, 92)

  ctx.fillStyle = '#5c7564'
  ctx.font = '500 17px "Microsoft YaHei", "PingFang SC", sans-serif'
  const dateW = ctx.measureText(p.dateLabel).width
  ctx.fillText(p.dateLabel, W - 88 - dateW, 92)

  // 4) 书名大标题 + 题材小标签
  ctx.fillStyle = '#182b1e'
  ctx.font = '700 38px "Microsoft YaHei", "PingFang SC", sans-serif'
  ctx.fillText(`《${p.bookTitle}》`, 84, 154)

  if (p.tagLabel) {
    const titleW = ctx.measureText(`《${p.bookTitle}》`).width
    const bx = Math.min(84 + titleW + 16, W - 260)
    ctx.font = '500 16px "Microsoft YaHei", "PingFang SC", sans-serif'
    const tw = ctx.measureText(p.tagLabel).width
    drawRoundedRect(ctx, bx, 125, tw + 24, 32, 10)
    ctx.fillStyle = 'rgba(43, 111, 71, 0.12)'
    ctx.fill()
    ctx.fillStyle = '#2b6f47'
    ctx.fillText(p.tagLabel, bx + 12, 147)
  }

  // 5) 三格核心数字卡
  const stats = [
    { label: '今日净增', value: `${p.todayWords.toLocaleString()}`, unit: '字' },
    { label: '累计字数', value: `${(p.totalWords / 10000).toFixed(1)}`, unit: '万字' },
    { label: '连续写作', value: `${p.streakDays}`, unit: '天' },
  ]
  const cardW = 284
  const cardH = 122
  const gap = 26
  const startX = 88
  const cardY = 192
  stats.forEach((s, idx) => {
    const cx = startX + idx * (cardW + gap)
    drawRoundedRect(ctx, cx, cardY, cardW, cardH, 16)
    ctx.fillStyle = '#f2f7ef'
    ctx.fill()
    ctx.strokeStyle = 'rgba(43, 111, 71, 0.15)'
    ctx.lineWidth = 1.5
    ctx.stroke()

    ctx.fillStyle = '#536d5b'
    ctx.font = '500 17px "Microsoft YaHei", "PingFang SC", sans-serif'
    ctx.fillText(s.label, cx + 24, cardY + 38)

    ctx.fillStyle = '#1f5b38'
    ctx.font = '700 40px "Microsoft YaHei", "PingFang SC", sans-serif'
    ctx.fillText(s.value, cx + 24, cardY + 94)
    const vw = ctx.measureText(s.value).width
    ctx.fillStyle = '#4f6d59'
    ctx.font = '500 18px "Microsoft YaHei", "PingFang SC", sans-serif'
    ctx.fillText(s.unit, cx + 32 + vw, cardY + 92)
  })

  // 6) 近 12 周微缩热力图
  ctx.fillStyle = '#536d5b'
  ctx.font = '500 15px "Microsoft YaHei", "PingFang SC", sans-serif'
  ctx.fillText('近 12 周码字节奏', 88, 360)

  const maxDay = Math.max(1000, ...p.heatmap)
  const cellSize = 18
  const cellGap = 6
  const heatX = 88
  const heatY = 376
  for (let w = 0; w < 12; w++) {
    for (let d = 0; d < 7; d++) {
      const idx = w * 7 + d
      const val = p.heatmap[idx] ?? 0
      const ratio = val <= 0 ? 0 : Math.min(1, val / maxDay)
      ctx.fillStyle = ratio === 0
        ? '#e4eee0'
        : ratio < 0.25
          ? '#b8dbb0'
          : ratio < 0.6
            ? '#73b87a'
            : '#2b6f47'
      drawRoundedRect(ctx, heatX + w * (cellSize + cellGap), heatY + d * (cellSize + cellGap), cellSize, cellSize, 4)
      ctx.fill()
    }
  }

  // 7) 底部座右铭（右侧留白呼应热力图）
  const mottoX = 410
  drawRoundedRect(ctx, mottoX, 376, W - 88 - mottoX, 162, 16)
  ctx.fillStyle = 'rgba(43, 111, 71, 0.06)'
  ctx.fill()
  ctx.fillStyle = '#2d4d38'
  ctx.font = '500 22px "Microsoft YaHei", "PingFang SC", sans-serif'
  ctx.fillText(`“${p.motto}”`, mottoX + 28, 452)
  ctx.fillStyle = '#6c8574'
  ctx.font = '400 14px "Microsoft YaHei", "PingFang SC", sans-serif'
  ctx.fillText('仅展示统计进度 · 不含任何作品正文或设定内容', mottoX + 28, 502)
}
