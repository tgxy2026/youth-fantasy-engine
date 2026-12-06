/**
 * 大纲章号解析与顺延推算（3.8.4 · C2 / F5）
 *
 * 细纲卡名没有强格式，常见写法至少三种：
 *   · 「第12章 听雪」「第十二章 听雪」—— 章号在名称中段；
 *   · 「001 听雪」「12、听雪」—— 数字前缀；
 *   · 「序章」「楔子」—— 不占正文章号，折算时应视作 0。
 *
 * 结构模板节拍对照与「新建章节」默认名都依赖同一口径，
 * 这里集中成纯函数，避免界面各处各写一份正则。
 */

const CN_DIGIT: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
}
const CN_UNIT: Record<string, number> = { 十: 10, 百: 100, 千: 1000 }

/** 序章 / 楔子这类不占正文章号的标题（后面可跟空白、标点或直接结束） */
const PREFACE_RE = /^(?:序章|楔子|序幕|引子|前言|序)(?:$|[\s·—\-、:：.．,，])/

/**
 * 解析阿拉伯式中文数字（十二 / 二十三 / 一百零二 / 两千一十）。
 * 非法字符或非正数返回 null —— 调用方据此回退到 0，而不是猜一个数。
 */
export function parseChineseNumber(input: string): number | null {
  const text = input.trim()
  if (!text) return null
  let total = 0
  let number = 0
  let seen = false
  for (const ch of text) {
    const digit = CN_DIGIT[ch]
    if (digit !== undefined) {
      number = digit
      seen = true
      continue
    }
    const unit = CN_UNIT[ch]
    if (unit !== undefined) {
      if (!seen && number === 0) number = 1
      total += number * unit
      number = 0
      seen = true
      continue
    }
    return null
  }
  const value = total + number
  return value > 0 ? value : null
}

/**
 * 从细纲卡名解析章号；解析不到返回 0（序章 / 楔子同样归 0）。
 *
 * 顺序有意固定：先认「第…章」（能同时覆盖中/阿拉伯数字），
 * 再认名称开头的数字前缀，最后才放弃。既有「第N章」的解析结果完全不变。
 */
export function chapterNoFromName(name: string | null | undefined): number {
  const text = (name ?? '').trim()
  if (!text) return 0
  if (PREFACE_RE.test(text)) return 0

  const ascii = text.match(/第\s*(\d+)\s*章/)
  if (ascii) return Number(ascii[1]) || 0

  const chinese = text.match(/第\s*([零〇一二两三四五六七八九十百千]+)\s*章/)
  if (chinese) return parseChineseNumber(chinese[1]) ?? 0

  // 数字前缀：「001 听雪」「12、听雪」「003」—— 允许前导零，遇到非数字即止
  const prefix = text.match(/^\s*0*(\d+)(?!\d)/)
  if (prefix) return Number(prefix[1]) || 0

  return 0
}

/** 推算下一个章节号（取已有记录里最大的可解析章号 + 1） */
export function nextChapterNo(records: readonly { name: string }[]): string {
  let max = 0
  for (const record of records) max = Math.max(max, chapterNoFromName(record.name))
  return String(max + 1)
}
