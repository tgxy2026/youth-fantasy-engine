// ============ 搜索替换 2.0：查询选项 / 全字中文口径 / 正则与捕获组 / 防护 / 预览 ============
//
// 4.0 Phase A：内核重写为 searchQuery.ts，searchReplace.ts 只做兼容包装。
// 钉住：
//  ① 旧导出（searchChapters / replaceAllInContent）默认口径与 3.9.5 一致；
//  ② 大小写开关、全字匹配（中文按词字符相邻判定，不套 JS \b）、正则与捕获组展开、非法引用按字面；
//  ③ 零宽匹配不死循环、非法正则/过长/嵌套无界量词不崩不替换、命中上限截断标记；
//  ④ 章名只参与定位不计可替换数（同旧口径）；替换预览 planReplace 只算不写；
//  ⑤ 面板：选项默认值、220ms 防抖、IME 组合期不搜、快速替换防错配、预览与帮助文档同步。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { Chapter } from '../src/lib/types'
import {
  compileQuery, expandReplacement, isWholeWordSpan, isWordChar, MAX_MATCHES_PER_TEXT,
  MAX_PATTERN_LENGTH, type SearchQuery,
} from '../src/lib/editor/searchQuery'
import {
  LEGACY_SEARCH_QUERY, MAX_REPLACE_SAMPLES, planReplace, replaceableCount, replaceAllInContent,
  replaceAllWithQuery, replaceTargets, searchChapters, searchChaptersV2,
} from '../src/lib/editor/searchReplace'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}
const read = (file: string) => readFileSync(path.join(process.cwd(), file), 'utf8')

const chapter = (id: string, title: string, content: string): Chapter => ({
  id, projectId: 'p1', title, content, wordCount: 0, volumeId: 'v1', order: 0, summary: '',
  status: '草稿', createdAt: 0, updatedAt: 0,
} as Chapter)

const literal = (text: string, opts: Partial<Omit<SearchQuery, 'text'>> = {}): SearchQuery =>
  ({ text, ...LEGACY_SEARCH_QUERY, ...opts })
const regex = (text: string, opts: Partial<Omit<SearchQuery, 'text'>> = {}): SearchQuery =>
  ({ text, literal: false, caseSensitive: true, wholeWord: false, ...opts })

const CH1 = chapter('c1', '第1章 风起', '林砚提着剑出门。林砚回头看了一眼。')
const CH2 = chapter('c2', '第2章 林砚的夜', '夜色很深，没有人来。')
const CH3 = chapter('c3', '第3章 收束', '少年负剑出山门。')

function main() {
  // ---------- ① 旧导出默认行为回归 ----------
  {
    ok('旧 searchChapters 默认仍是字面区分大小写（小写查不到）',
      searchChapters([CH1], '林砚').length === 1 && searchChapters([CH1], 'RW')?.length === 0)
    ok('旧 searchChapters 章名只命中时 count=0 且 titleHit=true',
      (() => { const h = searchChapters([CH2], '林砚'); return h.length === 1 && h[0].count === 0 && h[0].titleHit })(),
      JSON.stringify(searchChapters([CH2], '林砚')))
    ok('旧 replaceAllInContent 字面替换，关键词含元字符不炸',
      replaceAllInContent('（注）与（注）', '（注）', '〔注〕') === '〔注〕与〔注〕'
      && replaceAllInContent('a*b.c', '.', '!') === 'a*b!c')
    ok('字面模式替换文本里的 $1 原样输出（不展开）',
      replaceAllInContent('甲', '甲', '$1') === '$1')
    ok('旧接口与 V2 默认查询结果一致',
      JSON.stringify(searchChapters([CH1, CH2, CH3], '林砚'))
      === JSON.stringify(searchChaptersV2([CH1, CH2, CH3], literal('林砚'))))
  }

  // ---------- ② 大小写与全字 ----------
  {
    const content = 'The sword and the sword. SWORD!'
    ok('默认区分大小写：只命中完全一致的两处 sword',
      searchChaptersV2([chapter('a', 't', content)], literal('sword'))[0]?.count === 2)
    const insensitive = searchChaptersV2([chapter('a', 't', content)], literal('sword', { caseSensitive: false }))
    ok('关闭大小写后三种写法都命中（3 处）', insensitive[0]?.count === 3, JSON.stringify(insensitive[0]?.count))
    ok('大小写不敏感替换保留目标替换文本',
      replaceAllWithQuery(content, literal('sword', { caseSensitive: false }), 'blade')
        === 'The blade and the blade. blade!')

    ok('词字符判定：汉字与 ASCII 字母数字下划线是词字符，标点空格不是',
      isWordChar('中') && isWordChar('a') && isWordChar('9') && isWordChar('_')
      && !isWordChar('，') && !isWordChar('。') && !isWordChar(' ') && !isWordChar(''))
    ok('中文全字：去中州城 不算全字（相邻「去」「城」是词字符）',
      !isWholeWordSpan('去中州城', 1, 2))
    ok('中文全字：，中州。 算全字（相邻标点）', isWholeWordSpan('，中州。', 1, 2))
    ok('中文全字：单独中州 / 标点边界算全字',
      isWholeWordSpan('中州', 0, 2) && isWholeWordSpan('，中州', 1, 2) && isWholeWordSpan('中州。', 0, 2))
    ok('英文全字：red 里的 ed 不算全字，ed. / ed 算全字',
      !isWholeWordSpan('red', 1, 2) && isWholeWordSpan('ed.', 0, 2) && isWholeWordSpan(' an ed ', 4, 2))
    ok('全字查询：中州 在「中州城，中州。」只命中后一处（1 处）',
      searchChaptersV2([chapter('a', 't', '中州城，中州。')], literal('中州', { wholeWord: true }))[0]?.count === 1)
    ok('全字替换只改完整词：「中州」不误伤「中州城」',
      replaceAllWithQuery('去中州城，中州。', literal('中州', { wholeWord: true }), '荆州')
        === '去中州城，荆州。')
    ok('全字 + 大小写不敏感：ed 不命中 red 里的 ed，命中独立 ED',
      searchChaptersV2([chapter('a', 't', 'red ED')], literal('ed', { caseSensitive: false, wholeWord: true }))[0]?.count === 1)
    ok('正则 + 全字：\\d+ 只命中两侧非词字符的数字串',
      (() => {
        const h = searchChaptersV2([chapter('a', 't', 'a12 34b 56')], regex('\\d+', { wholeWord: true }))
        return h[0]?.count === 1
      })())
  }

  // ---------- ③ 正则、捕获组与非法引用 ----------
  {
    const chapters = [chapter('c1', '第1章 起', '第12章开始，第3章结束。')]
    const q = regex('第(\\d+)章')
    const hits = searchChaptersV2(chapters, q)
    ok('正则匹配：第(\\d+)章 命中 2 处', hits[0]?.count === 2, JSON.stringify(hits[0]?.count))
    ok('正则替换捕获组：$1 → 第$1回',
      replaceAllWithQuery(chapters[0].content, q, '第$1回') === '第12回开始，第3回结束。')
    ok('$& 展开整段命中', replaceAllWithQuery('ab', regex('a'), '[$&]') === '[a]b')
    ok('$$ 输出字面美元符', replaceAllWithQuery('ab', regex('a'), '$$') === '$b')
    ok('同一模式多组按 $1/$2 展开',
      replaceAllWithQuery('甲-乙', regex('(甲)-(乙)'), '$2$1') === '乙甲')
    ok('引用了不存在的捕获组：按字面输出（$2 原样）',
      replaceAllWithQuery('第12章', regex('第(\\d+)章'), '第$1回$2') === '第12回$2')
    ok('非法引用有提示', !!compileQuery(regex('第(\\d+)章')).replacementWarning('第$1回$2'))
    ok('合法引用无提示', compileQuery(regex('第(\\d+)章')).replacementWarning('第$1回') === undefined)
    ok('$0 视为非法引用按字面并提示',
      replaceAllWithQuery('ab', regex('a'), '$0') === '$0b'
      && !!compileQuery(regex('a')).replacementWarning('$0'))
    ok('替换文本里的非 $ 引用字符原样（$a）', replaceAllWithQuery('a', regex('a'), '$a') === '$a')
    ok('大小写不敏感正则（i）：SWORD 命中 sword',
      replaceAllWithQuery('SWORD and sword', regex('sword', { caseSensitive: false }), '剑') === '剑 and 剑')
    ok('默认正则区分大小写：SWORD 不被 sword 命中',
      replaceAllWithQuery('SWORD and sword', regex('sword'), '剑') === 'SWORD and 剑')
    ok('正则匹配中文与标点：， 替换为 、',
      replaceAllWithQuery('甲，乙，丙', regex('，'), '、') === '甲、乙、丙')
    ok('expandReplacement 字面模式不展开 $&', expandReplacement('$&', 'a', ['a'], false) === '$&')
  }

  // ---------- ④ 非法 / 危险查询与防护 ----------
  {
    const bad = compileQuery(regex('('))
    ok('非法正则不抛异常、返回可读错误', bad.valid === false && !!bad.error && bad.error.includes('正则'))
    ok('非法正则搜索返回空结果、替换原样返回', (() => {
      const chs = [chapter('a', 't', 'abc')]
      return searchChaptersV2(chs, regex('(')).length === 0
        && replaceAllWithQuery('abc', regex('('), 'X') === 'abc'
    })())
    ok('空查询非法（字面空白 / 正则空串）', !compileQuery(literal('   ')).valid && !compileQuery(regex('')).valid)
    ok('超长正则被拒（> MAX_PATTERN_LENGTH）',
      !compileQuery(regex('a'.repeat(MAX_PATTERN_LENGTH + 1))).valid
      && compileQuery(regex('a'.repeat(MAX_PATTERN_LENGTH))).valid)
    ok('嵌套无界量词被拦：(a+)+ / (a*)* / (a+){2,} 非法',
      !compileQuery(regex('(a+)+')).valid && !compileQuery(regex('(a*)*')).valid
      && !compileQuery(regex('(a+){2,}')).valid)
    ok('有界量词组与普通组不受影响：(\\d{1,3})+ / (ab)+ 合法',
      compileQuery(regex('(\\d{1,3})+')).valid && compileQuery(regex('(ab)+')).valid)
    ok('字符类里的 + * 不误判：([+*])+ 合法', compileQuery(regex('([+*])+')).valid)

    // 零宽匹配：不丢字符、不无限循环
    ok('^ 替换 = 只在开头插入一次', replaceAllWithQuery('甲乙', regex('^'), '◆') === '◆甲乙')
    ok('$ 替换 = 只在结尾插入一次', replaceAllWithQuery('甲乙', regex('$'), '◆') === '甲乙◆')
    ok('(?=a) 零宽前瞻逐个位置插入', replaceAllWithQuery('aaa', regex('(?=a)'), '-') === '-a-a-a')
    ok('a* 可在任意文本完成、不死循环', (() => {
      const out = replaceAllWithQuery('ba', regex('a*'), 'X')
      return typeof out === 'string' && out.length > 0
    })())
    ok('零宽前瞻跨代理对前进一步不破坏 emoji',
      replaceAllWithQuery('a😀b', regex('(?=😀)'), 'X') === 'aX😀b')
    ok('零宽匹配可被统计（^ 命中 1 处）',
      searchChaptersV2([chapter('a', 't', '甲乙')], regex('^'))[0]?.count === 1)

    // 命中上限：只截断统计，替换仍完整
    const big = 'a'.repeat(10)
    const capped = compileQuery(regex('a')).findAll(big, 3)
    ok('findAll 达到上限时截断并标 truncated',
      capped.matches.length === 3 && capped.truncated === true)
    ok('findAll 恰好命中上限且无更多时不误标 truncated',
      compileQuery(regex('a')).findAll('aaa', 3).truncated === false)
    ok('默认上限常量足够大（50000）', MAX_MATCHES_PER_TEXT >= 10_000)
    ok('超上限文本搜索标记 hit.truncated 但仍可完整替换', (() => {
      const ch = chapter('a', 't', 'x'.repeat(MAX_MATCHES_PER_TEXT + 5))
      const hit = searchChaptersV2([ch], regex('x'))[0]
      const replaced = replaceAllWithQuery(ch.content, regex('x'), 'y')
      return hit?.truncated === true && hit.count === MAX_MATCHES_PER_TEXT
        && replaced.length === MAX_MATCHES_PER_TEXT + 5 && !replaced.includes('x')
    })())
  }

  // ---------- ⑤ 章名口径 / 分类与预览 ----------
  {
    const hits = searchChaptersV2(
      [chapter('c1', '风起的夜', '剑出鞘了。'), chapter('c2', '第2章 剑名', '只有正文命中。'), chapter('c3', '第3章', '剑与剑光')],
      literal('剑'),
    )
    ok('V2 章名命中照旧参与定位、正文数仍只算正文',
      hits.length === 3 && hits[0].count === 1 && !hits[0].titleHit && hits[1].count === 0 && hits[1].titleHit)
    ok('V2 只命中章名的章 count=0、可替换数不含它',
      replaceableCount(hits) === 3 && replaceTargets(hits).map(h => h.chapter.id).join(',') === 'c1,c3')
    ok('上下文最多 5 段', (() => {
      const many = chapter('c9', '第9章', Array.from({ length: 9 }, () => '甲').join('乙'))
      const h = searchChaptersV2([many], literal('甲'))[0]
      return h.contexts.length === 5 && h.count === 9
    })())

    const plan = planReplace(hits, literal('剑'), '刀')
    ok('预览 planReplace：章数/处数正确、只算不写（原章节内容未变）',
      plan.valid && plan.chapterCount === 2 && plan.totalMatches === 3
      && hits[2].chapter.content === '剑与剑光')
    ok('预览样例最多 5 条且含替换前后片段',
      plan.samples.length === 2
      && plan.samples[0].before.includes('剑') && plan.samples[0].after.includes('刀')
      && !plan.samples[0].after.includes('剑'))
    ok('预览样例上限常量 = 5', MAX_REPLACE_SAMPLES === 5)
    ok('预览对非法查询返回 valid=false 与 error',
      planReplace(hits, regex('('), 'x').valid === false && !!planReplace(hits, regex('('), 'x').error)
    ok('预览提示非法捕获引用（正则模式）',
      !!planReplace(searchChaptersV2([CH1], regex('(林)砚')), regex('(林)砚'), '$2')?.warning)
    ok('字面模式预览无捕获组提示', planReplace(hits, literal('剑'), '$1').warning === undefined)
    ok('预览样例数量超过 5 章时截断为 5', (() => {
      const manyChapterHits = Array.from({ length: 8 }, (_, i) => chapter(`k${i}`, `章${i}`, '剑光'))
      const p = planReplace(searchChaptersV2(manyChapterHits, literal('剑')), literal('剑'), '刀')
      return p.chapterCount === 8 && p.samples.length === MAX_REPLACE_SAMPLES
    })())
  }

  // ---------- ⑤-b 零分配 countAndSample ----------
  {
    const text = Array.from({ length: 20 }, (_, i) => `sword_${i} sword`).join(' ')
    const c1 = compileQuery(literal('sword', { wholeWord: true }))
    const all1 = c1.findAll(text)
    const cs1 = c1.countAndSample(text, 5)
    ok('countAndSample 全字计数与 findAll 一致且仅保留前 N 样例',
      cs1.count === all1.matches.length && cs1.samples.length === 5
      && cs1.samples.every((s, i) => s.index === all1.matches[i].index && s.length === all1.matches[i].length)
      && cs1.truncated === all1.truncated)

    const cZero = compileQuery(regex('(?=s)'))
    const allZ = cZero.findAll('sss')
    const csZ = cZero.countAndSample('sss', 2)
    ok('countAndSample 零宽匹配与 findAll 一致',
      csZ.count === allZ.matches.length && csZ.samples.length === 2 && !csZ.truncated)

    const csTrunc = compileQuery(literal('x')).countAndSample('xxxxxxxxxx', 3, 5)
    ok('countAndSample 达到 maxMatches 时正确截断并标 truncated',
      csTrunc.count === 5 && csTrunc.samples.length === 3 && csTrunc.truncated)
  }

  // ---------- ⑥ 界面 / 帮助文档源码闸 ----------
  {
    const panel = read('src/components/editor/SearchReplacePanel.tsx')
    const querySrc = read('src/lib/editor/searchQuery.ts')
    const editorHelp = read('src/lib/help/articles/editor.ts')
    const registry = read('src/lib/help/registry.ts')
    ok('选项三个开关都在（区分大小写 / 全字匹配 / 正则）',
      panel.includes('Aa 区分大小写') && panel.includes('ab 全字匹配') && panel.includes('.* 正则'))
    ok('选项默认值与旧版一致：区分大小写开、全字关、正则关',
      /useState\(true\)/.test(panel) && panel.includes('useState(false)')
      && panel.includes('const [caseSensitive, setCaseSensitive] = useState(true)')
      && panel.includes('const [wholeWord, setWholeWord] = useState(false)')
      && panel.includes('const [regexMode, setRegexMode] = useState(false)'))
    ok('输入防抖 220ms 且常量唯一', panel.includes('SEARCH_DEBOUNCE_MS = 220') && panel.includes('setTimeout(() => { performSearch() }, SEARCH_DEBOUNCE_MS)'))
    ok('IME 组合期不自动搜索、选字结束再搜',
      panel.includes('onCompositionStart') && panel.includes('onCompositionEnd')
      && panel.includes('if (composing) return') && panel.includes('!e.nativeEvent.isComposing'))
    ok('默认三选项直通旧入口，其余走 V2 查询内核',
      panel.includes('legacy ? searchChapters(corpus, q) : searchChaptersV2(corpus, query)'))
    ok('查询结果与快照绑定，改输入后的旧结果不允许替换（防新查询+旧命中错配）',
      panel.includes('searchedQuery') && panel.includes('resultsFresh')
      && /disabled=\{!searched \|\| !resultsFresh/.test(panel)
      && panel.includes('if (!query || replaceable === 0 || replacing || !resultsFresh) return'))
    ok('替换前预览接 planReplace 且展示最多 5 条样例', panel.includes('planReplace(hits, searchedQuery, replacement)') && panel.includes('replacePlan.samples'))
    ok('查询错误以可读 alert 呈现，不静默', /queryError && \([\s\S]{0,200}role="alert"/.test(panel))
    ok('保留快照/部分写/owner/取消/分批渲染的既有链路',
      panel.includes('db.createSnapshot(hit.chapter, \'auto\', owner)')
      && panel.includes('db.patchChapter(hit.chapter.id') && panel.includes('cancelReplaceRef')
      && panel.includes('onReplaced(hit.chapter.id, next)') && panel.includes('confirmDialog'))
    ok('内核不依赖 React/db（纯函数）', !querySrc.includes('react') && !querySrc.includes('@/lib/db'))
    ok('帮助文章同步了新选项与替换预览说明',
      editorHelp.includes('Aa 区分大小写') && editorHelp.includes('ab 全字匹配') && editorHelp.includes('.* 正则')
      && editorHelp.includes('0.2 秒') && editorHelp.includes('$1…$9') && editorHelp.includes('前后样例'))
    ok('帮助内容版本已 +1（改动文章必须同步 CONTENT_VERSION）',
      /export const CONTENT_VERSION = \d+/.test(registry) && Number(registry.match(/CONTENT_VERSION = (\d+)/)?.[1]) >= 55,
      String(registry.match(/CONTENT_VERSION = (\d+)/)?.[1]))
  }

  // ---------- 4.1.0 查找替换：命中偏移 + 精确跳转 + 定位高亮接线 ----------
  {
    const content = '开头没有。\n中间有林砚，后面又有林砚。\n结尾。'
    const ch = chapter('h1', '测试章', content)
    const hits = searchChaptersV2([ch], literal('林砚'))
    const offset = content.indexOf('林砚')
    ok('命中带 firstMatch 偏移（点击标题直达第一处）', hits[0]?.firstMatch?.offset === offset && hits[0]?.firstMatch?.length === 2,
      JSON.stringify(hits[0]?.firstMatch))
    ok('命中带 matches 列表且与 contexts 一一对应（上下文可逐条跳转）',
      hits[0]?.matches?.length === hits[0]?.contexts.length && hits[0]?.matches?.[1]?.offset === content.lastIndexOf('林砚'))
    const titleOnly = searchChaptersV2([chapter('h2', '林砚传', '正文没有')], literal('林砚'))[0]
    ok('仅章名命中时不给偏移（只开章节，不瞎跳）', !!titleOnly && titleOnly.count === 0 && !titleOnly.firstMatch && !titleOnly.matches)
    ok('命中偏移切片正好是原文', hits[0]?.firstMatch != null
      && content.slice(hits[0].firstMatch.offset, hits[0].firstMatch.offset + hits[0].firstMatch.length) === '林砚')

    const panel = read('src/components/editor/SearchReplacePanel.tsx')
    const editor = read('src/components/editor/NovelEditor.tsx')
    ok('查找替换面板提供 jumpToHit 并优先使用命中偏移', panel.includes('jumpToHit(hit)') && panel.includes('hit.firstMatch') && panel.includes('hit.matches?.[i]'))
    ok('每段上下文可点击跳转到该处命中', /hit\.matches\?\.\[i\][\s\S]{0,260}jumpToHit\(hit, m\)/.test(panel))
    ok('编辑器全局查找跳转走导航位置（同章/跨章都精确定位）',
      /onOpenChapter=\{\(id, position\) =>[\s\S]{0,160}onNavigate\('editor', id, undefined, position\)/.test(editor))
  }

  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} searchReplaceV2 ${pass}/${pass + fail}`)
  if (fail) process.exitCode = 1
}

main()
