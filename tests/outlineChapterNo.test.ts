/**
 * 3.8.4 · C2：大纲章号解析与顺延推算（纯函数）
 *
 * 覆盖细纲卡名常见的三类写法与序章兜底，防止结构模板节拍对照 / 新建章节默认名
 * 因命名格式不同而失准。
 */
import { chapterNoFromName, nextChapterNo, parseChineseNumber } from '../src/lib/outline/chapterNo'

let pass = 0, fail = 0
const ok = (name: string, cond: boolean, extra = '') => {
  if (cond) { pass++; console.log(`  PASS ${name}`) }
  else { fail++; console.log(`  FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}
const eq = (name: string, got: unknown, want: unknown) =>
  ok(name, got === want, `got ${String(got)} / want ${String(want)}`)

console.log('\n▶ outlineChapterNo')

// ---------- 阿拉伯数字章号（既有口径不得破坏） ----------
eq('第12章 → 12', chapterNoFromName('第12章 听雪'), 12)
eq('第 3 章（空格）→ 3', chapterNoFromName('第 3 章 夜行'), 3)
eq('第001章（前导零）→ 1', chapterNoFromName('第001章'), 1)

// ---------- 中文数字 ----------
eq('第十二章 → 12', chapterNoFromName('第十二章 听雪'), 12)
eq('第一章 → 1', chapterNoFromName('第一章'), 1)
eq('第二十三章 → 23', chapterNoFromName('第二十三章 雨停'), 23)
eq('第一百零二章 → 102', chapterNoFromName('第一百零二章'), 102)
eq('第两千零一章 → 2001', chapterNoFromName('第两千零一章'), 2001)

// ---------- 数字前缀 ----------
eq('001 听雪 → 1', chapterNoFromName('001 听雪'), 1)
eq('12、夜行 → 12', chapterNoFromName('12、夜行'), 12)
eq('003 → 3', chapterNoFromName('003'), 3)

// ---------- 序章 / 楔子兜底 ----------
eq('序章 → 0', chapterNoFromName('序章'), 0)
eq('楔子 → 0', chapterNoFromName('楔子：旧事'), 0)
eq('序（单独）→ 0', chapterNoFromName('序'), 0)
eq('前言 → 0', chapterNoFromName('前言'), 0)

// ---------- 解析不到 ----------
eq('无章号 → 0', chapterNoFromName('雨夜来客'), 0)
eq('空串 → 0', chapterNoFromName(''), 0)
eq('null → 0', chapterNoFromName(null), 0)

// ---------- 中文数字解析器边界 ----------
eq('二十 → 20', parseChineseNumber('二十'), 20)
eq('十 → 10', parseChineseNumber('十'), 10)
eq('一百零二 → 102', parseChineseNumber('一百零二'), 102)
eq('非法字符 → null', parseChineseNumber('十二a'), null)
eq('零 → null（非正数不算章号）', parseChineseNumber('零'), null)

// ---------- 顺延推算 ----------
eq('混合命名取最大可解析章号 + 1', nextChapterNo([
  { name: '序章' }, { name: '第一章' }, { name: '第12章' }, { name: '第十三章' }, { name: '001 听雪' }, { name: '未命名' },
]), '14')
eq('序章 / 楔子不计入章号 ⇒ 下一章为 1', nextChapterNo([{ name: '序章' }, { name: '楔子' }]), '1')
eq('空列表 ⇒ 1', nextChapterNo([]), '1')
eq('中文数字参与最大值判断', nextChapterNo([{ name: '第九章' }, { name: '第10章' }]), '11')

console.log(`\n  结果：${pass} pass / ${fail} fail`)
if (fail > 0) process.exit(1)
