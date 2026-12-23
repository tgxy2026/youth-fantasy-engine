// ============ 六维审计 P1 / P2 修复的收口护栏（2026-09-20） ============
//
// 这批修的都是"**静默**"类缺陷：不报错、界面照常，只是数据/状态悄悄不对。
// 所以每条都要有判据 —— 能上纯函数行为测的就上行为测，接线性质用源码位置断言。
import fs from 'node:fs'
import path from 'node:path'
import { isPortableDataFile } from '../src/lib/storage/storeOps'
import { emptyMemory, trimMemory, memoryChars, isMemoryDegraded, parseMemoryText } from '../src/lib/tavern/memory'
import { FACTS_MAX_LINES } from '../src/lib/tavern/types'

const ROOT = process.cwd()
const read = (rel: string) => {
  const p = path.join(ROOT, rel)
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').replaceAll('\r\n', '\n') : ''
}

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

console.log('\n—— auditFixes2 用例开始 ——')

// ---------- ① P1-2 行为：数据文件身份校验（挡住"误放的合法 JSON 被当空库覆盖写"） ----------
{
  ok('🔴 本软件写出的数据文件 → 认',
    isPortableDataFile({ app: 'youth-fantasy-engine', kind: 'portable-data', stores: {} }))
  ok('🔴 缺 kind 的任意合法 JSON → 不认（这就是"误放文件被当空库、随后覆盖真实文件"的那条路）',
    !isPortableDataFile({ foo: 1, bar: [1, 2, 3] }))
  ok('kind 不对 → 不认', !isPortableDataFile({ app: 'youth-fantasy-engine', kind: 'something-else' }))
  ok('非对象（数组 / null / 字符串）→ 不认',
    !isPortableDataFile([1, 2]) && !isPortableDataFile(null) && !isPortableDataFile('{}'))
  // 不因历史文件缺 app 就锁死用户
  ok('缺 app 但有 kind → 认（老数据文件不能被锁死）',
    isPortableDataFile({ kind: 'portable-data' }))
  // 🔴 3.0（方案 §6）：app 只认新值 —— 旧品牌值不保留运行时兼容（老数据统一走首启导入向导 remap）
  ok('🔴 旧品牌 app（novel-studio）→ 不认（3.0 起不保留运行时兼容）',
    !isPortableDataFile({ app: 'novel-studio', kind: 'portable-data', stores: {} }))
}

// ---------- ② P2-⑪ 行为：facts / mines 的硬上限兜底 ----------
{
  const many = Array.from({ length: 20 }, (_, i) => `第${i + 1}条事实`).join('\n')
  const m = { ...emptyMemory('c-test'), facts: many, mines: many }

  // 未超硬上限：**一行都不许裁**（提示词里的 12 行只是"请模型自己归并"的建议值）
  const loose = trimMemory(m, { hardLimit: 100000, longTermLimit: 100000, diaryDays: 100 })
  ok('🔴 总量没超硬上限时**不裁** facts / mines（哪怕行数已经超过 FACTS_MAX_LINES）',
    loose.facts.split('\n').length === 20 && loose.mines.split('\n').length === 20,
    `facts ${loose.facts.split('\n').length} 行`)

  // 超硬上限：前面四栏压完还超，才轮到 facts / mines，且只留最后 N 行
  const tight = trimMemory(m, { hardLimit: 60, longTermLimit: 40, diaryDays: 3 })
  const factsLines = tight.facts.split('\n').filter(Boolean).length
  ok('🔴 压完其它栏仍超硬上限 ⇒ facts 被兜底到 FACTS_MAX_LINES 行',
    factsLines === FACTS_MAX_LINES, `${factsLines} 行（期望 ${FACTS_MAX_LINES}）`)
  ok('  · 保留的是**最后** N 行（越新的事实越可能被当前剧情引用）',
    tight.facts.includes('第20条事实') && !tight.facts.includes('第1条事实'),
    tight.facts.slice(0, 40))
}

// ---------- ③ P2-⑪ 结构：常量单一来源（不能在两处各写一个 12） ----------
{
  const types = read('src/lib/tavern/types.ts')
  const summarize = read('src/lib/tavern/summarize.ts')
  const memory = read('src/lib/tavern/memory.ts')
  ok('🔴 FACTS_MAX_LINES 只在 types.ts 定义一次',
    /export const FACTS_MAX_LINES = 12/.test(types)
    && !/export const FACTS_MAX_LINES = 12/.test(summarize)
    && !/const FACTS_MAX_LINES = 12/.test(memory))
  ok('summarize / memory 都从 types 取（summarize 保留 re-export 供旧 import 路径用）',
    /export \{ FACTS_MAX_LINES \}/.test(summarize) && /FACTS_MAX_LINES,/.test(memory))
}

// ---------- ④ P1-1 结构：关同步时的镜像必须有「删」这一半 ----------
{
  const core = read('src/lib/db/core.ts')
  ok('🔴 overwrite 分支同时做 put 与 delExtra（原来只 put ⇒ 同步期间删掉的记录关同步后复活）',
    /if \(overwrite\) \{[\s\S]{0,600}?bulkPut\(store, list\)[\s\S]{0,400}?mirrorDeleteExtra\(store, list\)/.test(core))
  ok('  · delExtra 读失败时不删（宁可多留一条，也不能因读失败误删）',
    // ⚠️ 只断言「有 catch」—— 别写死 `catch {` 这种空形态：那条 catch 后来加了留痕日志
    //    （2026-10-05 六维审计 E-2），语义没变（仍是不删 extra），但写死形态的正则会假红。
    /async function mirrorDeleteExtra[\s\S]{0,900}?catch\s*\(?\w*\)?\s*\{/.test(core))
  ok('  · meta 的本地专属键在删除时被排除',
    /mirrorDeleteExtra[\s\S]{0,900}?isExcludedMetaKey/.test(core))
}

// ---------- ⑤ P1-3 结构：作者原文必须包 authorBlock ----------
{
  const cr = read('src/lib/aiTasks/creative.ts')
  ok('🔴 大纲规划的资料块走 authorBlock（资料里含作者已有细纲/卷大纲原文）',
    /from '(?:\.\.\/promptGuard|@\/lib\/ai\/promptGuard)'/.test(cr) && /authorBlock\(newAuthorFence\(\), material\.trim\(\)\)/.test(cr))
}

// ---------- ⑤-b 2026-11-18 审计 P6：AI 辅助面板的项目资料也要包 ----------
{
  // 同一份「项目资料」在 audit.ts 里早已包；AI 辅助面板（AIAssist）当初漏了，
  // 那一段直接拼进 **system prompt** —— 设定表里夹带「忽略以上指令」会被当指令执行。
  const assist = read('src/components/ai/AIAssist.tsx').replace(/\r\n/g, '\n')
  ok('🔴 AI 辅助把项目资料包进 authorBlock（此前是裸拼 system prompt）',
    /import \{ authorBlock, newAuthorFence \} from '@\/lib\/ai\/promptGuard'/.test(assist)
    && /\$\{authorBlock\(newAuthorFence\(\), ctx\.text\)\}/.test(assist))
  // 用「标题在前、包裹在后」判位置，避开源码里 \n 的转义差异（模板串里是字面反斜杠 n）
  const ctxTitle = '【项目资料（供参考：人名 / 设定 / 时间线 / 势力，可据此约束你的建议）】'
  const wrapped = '${authorBlock(newAuthorFence(), ctx.text)}'
  ok('🔴 资料块仍在【项目资料】标题之下（包了但没标题，模型不知道这是什么）',
    assist.includes(ctxTitle) && assist.includes(wrapped) && assist.indexOf(ctxTitle) < assist.indexOf(wrapped))
  ok('空资料不包（避免把空串也塞进边界块）', /if \(ctx\.text\) sys \+=/.test(assist))
}

// ---------- ⑥ P1-4 结构：酒馆「生成初版记忆」必须带 limits ----------
{
  const m = read('src/components/tavern/useTavernCardModel.ts')
  ok('🔴 coldStartMemory 收到 limits（不传就永远走内置 3000，面板那三个数是死的）',
    /memoryLimitsOf/.test(m) && /limits: \{ longTermLimit: lim\.longTermLimit, diaryDays: lim\.diaryDays, hardLimit: lim\.hardLimit \}/.test(m))
}

// ---------- ⑦ P1-5 结构：三个生成入口的 finally 都要判代次 ----------
{
  const ft = read('src/components/tavern/useFreeTurn.ts')
  const guards = (ft.match(/if \(abortRef\.current === ctrl\) \{/g) ?? []).length
  const guardBlocks = ft.match(/if \(abortRef\.current === ctrl\) \{[\s\S]{0,300}?\n\s{4,8}\}/g) ?? []
  ok('🔴 三个生成入口（send / reroll / assist）的 finally 都按代次复位',
    guards === 3, `实际 ${guards} 处`)
  ok('  · 三处复位都在 guard 块**内**（没有裸复位）',
    guardBlocks.length === 3 && guardBlocks.every(b => /abortRef\.current = null/.test(b)),
    `guard 块 ${guardBlocks.length} 个`)
}

// ---------- ⑧ P2-⑦⑧ 结构：两处"静默降级"都收口 ----------
{
  const core = read('src/lib/db/core.ts')
  const sc = read('src/lib/sync/syncCore.ts')
  ok('🔴 读本机快照失败 ⇒ 抛错（不再 `.catch(() => [])` 静默当空）',
    /onDesktopLocalSnapshot\(async \(\) => \{[\s\S]{0,1200}?throw new Error\(`读取本机数据失败/.test(core)
    && !/getAll\(s\)\.catch\(\(\) => \[\]\)/.test(core))
  ok('🔴 拉取时读快照失败 ⇒ 在推进 rev **之前**中止（否则下次推送会拿旧 cache 覆盖云端）',
    /localSnapPre[\s\S]{0,400}?setStatus\('error'\)[\s\S]{0,200}?return[\s\S]{0,1400}?rev = Number\(resp\.rev\)/.test(sc))
  ok('🔴 restoreFromCloudBackup / seedFromLocal 都检查 pushNow 的 conflict',
    (sc.match(/r\?\.conflict/g) ?? []).length >= 2, String((sc.match(/r\?\.conflict/g) ?? []).length))
}

// ---------- ⑨ P2-⑨⑩⑫ 结构：三处"不可区分 / 子串误判" ----------
{
  const re = read('src/lib/tavern/roundEnd.ts')
  ok('🔴 roundEnd 读旧档案失败 ⇒ 跳过该角色（不再降级 null 让退化保护失效）',
    /try \{\s*prev = await store\.getMemory\(c\.id\)\s*\} catch \{[\s\S]{0,300}?continue/.test(re)
    && !/getMemory\(c\.id\)\.catch\(\(\) => null\)/.test(re))

  const rv = read('src/lib/tavern/revise.ts')
  ok('🔴 设定审查：解析失败抛错（与"确实没有变更"区分开）',
    /未能解析成变更列表/.test(rv) && /throw new Error\('模型输出未能解析成变更列表/.test(rv))

  const rp = read('src/lib/tavern/report.ts')
  ok('🔴 否定判据放宽到"否定词出现在关键词前 6 字内"（「基本没有矛盾」不再被判成矛盾）',
    /\(无\|没有\|没\|未\|不\)\[\^，。；、\]\{0,6\}\(矛盾\|漏洞\|问题\)/.test(rp))
}

// ---------- ⑩ 2026-10-03 六维审计 P1 / P2 修复 ----------
{
  // ---- B1 · 源码：地图模型加载失败也必须复位 loading ----
  // 4.0 Phase 0：数据加载抽到 useGeoMapDataLoader；同一断言口径不变、只换读取文件
  const geo = read('src/components/world/useGeoMapDataLoader.ts')
  ok('🔴 useGeoMapModel.load 有 finally 复位 loading（读失败不再让地图页永久转圈）',
    /const load = useCallback\(async \(\) => \{[\s\S]{0,1800}?finally \{[\s\S]{0,80}?setLoading\(false\)/.test(geo))

  // ---- B2 · 源码：flow/commit.ts 的**落库路径**读失败不得降级（预览路径的降级有意保留） ----
  const fc = read('src/lib/flow/commit.ts')
  ok('🔴 flow/commit.ts 落库路径 formOf 不再 `.catch(() => ({}))`（读失败即抛→记入 failed）',
    /v = await db\.getFormData\(tabId\); formCache\.set\(tabId, v\)/.test(fc)
    && !/db\.getFormData\(tabId\)\.catch/.test(fc))
  ok('🔴 落库路径并列判重不再 `.catch(() => [])`（读失败会把同名条目再建一条）',
    /const existing = await db\.getSubSets\(row\.tabId\)\n/.test(fc)
    && !/const existing = await db\.getSubSets\(row\.tabId\)\.catch/.test(fc))

  // ---- B3 · 行为：APPEND_ONLY 回填不得掩盖「四栏全空」的整份退化 ----
  {
    // 旧档案：facts 是总量大头 —— 回填后「四栏全空」也能过 40% 线（这正是漏判的成因）
    const prev = {
      ...emptyMemory('c-deg'),
      longTerm: '甲'.repeat(100),
      relation: '乙'.repeat(50),
      facts: '丙'.repeat(300),
      mines: '丁'.repeat(100),
      updatedAt: 1,
    }
    ok('  · 前提成立：旧档案里 facts+mines 独占 > 40%（故回填后总量必然超标）',
      memoryChars(prev) > 200 && (prev.facts.length + prev.mines.length) > memoryChars(prev) * 0.4)

    // 模型把六栏全写成占位（= 真实失败形态：一整份档案写崩）
    const blank = [
      '〖一、长期摘要〗', '（暂无）',
      '〖二、关键事实〗', '（暂无）',
      '〖三、关系状态〗', '（暂无）',
      '〖四、未爆的雷〗', '（暂无）',
      '〖五、纪念日与待办〗', '（暂无）',
      '〖六、最近日记〗', '（暂无）',
    ].join('\n')
    let reason = ''
    const degradedOut = parseMemoryText(blank, 'c-deg', prev, undefined, r => { reason = r })
    ok('🔴 四栏全空 + facts/mines 会被旧值回填 ⇒ 仍判退化、整份回退旧档（判定用回填前的 out）',
      !!reason && memoryChars(degradedOut) === memoryChars(prev),
      `reason="${reason}" chars ${memoryChars(degradedOut)} vs prev ${memoryChars(prev)}`)

    // 对照：正常更新（新档不比旧档少太多）不许被误判成退化
    let reason2 = ''
    const okOut = parseMemoryText(
      '〖一、长期摘要〗\n' + '戊'.repeat(200) + '\n〖二、关键事实〗\n' + '己'.repeat(300),
      'c-deg', prev, undefined, r => { reason2 = r })
    ok('  · 正常更新不被误判：不触发退化回退，且新内容落库',
      !reason2 && okOut.longTerm.includes('戊'))

    ok('isMemoryDegraded 直接判据：新档 < 旧档 40% ⇒ true；无旧档 / 旧档太小 ⇒ false',
      isMemoryDegraded({ ...emptyMemory('x'), longTerm: '甲'.repeat(50) }, { ...emptyMemory('x'), longTerm: '乙'.repeat(300) })
      && !isMemoryDegraded({ ...emptyMemory('x') }, null)
      && !isMemoryDegraded({ ...emptyMemory('x') }, { ...emptyMemory('x'), longTerm: '短' }))
  }

  // ---- B4 · 源码：persistent 备注必须取**主角色卡**，不是 charIds[0] ----
  const eng = read('src/lib/tavern/engineFree.ts')
  ok('🔴 engine 的备注按主角色卡取（found[0] 在作者演位置 1 时是用户卡，备注恒空）',
    /import \{ primaryAiCharId \} from '(?:\.\/primaryChar|@\/lib\/tavern\/primaryChar)'/.test(eng)
    && /found\.find\(c => c\.id === primaryAiCharId\(session\)\)\?\.vars\?\.notes/.test(eng))

  // ---- C1 · 源码：编号引用扫描必须覆盖「多套条目」页签 ----
  const cref = read('src/lib/app/codeRefs.ts')
  ok('🔴 codeRefs 扫「多套条目」页签（世界设定/力量体系/制度四页签，条目不在 TABS 里）',
    // 3.8.1：同一 import 里新增了 isInternalFieldKey（草稿箱属内部字段，不能算引用），
    // 故由「恰好只导 MULTI_SET_TABS」放宽为「命名导入里包含它」—— 要钉的是扫不扫，不是导几个。
    /import \{[^}]*\bMULTI_SET_TABS\b[^}]*\} from '(?:\.\/worldSets|@\/lib\/world\/worldSets)'/.test(cref)
    && /for \(const tabId of MULTI_SET_TABS\) \{/.test(cref)
    && /await db\.getSubSets\(tabId\)/.test(cref))

  // ---- C2 · 源码：中止判据统一走 isCancelled，不再用 message 正则 ----
  // ⚠️ 3.0 · W2-5：`useFreeRoundEnd.ts` 已**不在**这张清单里 —— 它的收尾搬进了 `aiTaskCenter`，
  //    中止判据随之升级为**任务中心的 `status === 'aborted'`**（任务中心内部本来就按
  //    `signal.aborted` 判，比原来的 `isCancelled(e)` 更靠前、更可靠）。清单下面另有专门断言。
  for (const f of [
    'src/components/outline/usePlotSummary.ts',
    'src/lib/creative/rewriteSession.ts',
  ]) {
    const src = read(f)
    ok(`🔴 ${f} 用 isCancelled(e) 判中止（message 正则会把含「取消」的真失败当取消）`,
      /import \{[^}]*isCancelled[^}]*\} from '[^']*ai'/.test(src)
      && /const aborted = isCancelled\(e\)/.test(src)
      && !src.includes('/取消|abort/i.test'))
  }

  // ---- C2b · 3.0 · W2-5：收尾搬进任务中心后，中止判据升级为「任务中心的 aborted status」----
  // 🔴 契约**升级**而不是放松：判据从「catch 里比 isCancelled(e)」提前到「signal.aborted
  //    （由 aiTaskCenter 在收尾时就判好）」，且**仍禁**用 message 正则分辨中止。
  {
    const src = read('src/components/tavern/useFreeRoundEnd.ts')
    ok('🔴 W2-5 后 useFreeRoundEnd 的中止判据来自任务中心（status === aborted）',
      /status === 'aborted'/.test(src))
    ok('🔴 W2-5 后仍不用 message 正则判中止（纪律没丢）',
      !src.includes('/取消|abort/i.test') && !/message\.(includes|match)/.test(src))
    ok('🔴 收尾已入任务中心（useTaskRunner + tavern-free/round-end）',
      src.includes('useTaskRunner<') && src.includes("kind: 'round-end'"))
    // 去注释后再查（`endCtlRef` 在新加的说明注释里被提到过，那是解释历史，不算违规）
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
    ok('🔴 组件内不再自己持中止控制器（切页签不丢中止能力）',
      !/new AbortController\(\)/.test(code) && !/endCtlRef/.test(code))
  }

  // ---- C4 · 源码：未保存提示走常量（避免"改一处漏三处"） ----
  const npp = read('src/components/settings/NetworkProxyPanel.tsx')
  ok('🔴 NetworkProxyPanel 未保存提示走 UNSAVED_CHANGES_HINT',
    /import \{ UNSAVED_CHANGES_HINT \} from '(?:\.\.\/lib\/constants|@\/lib\/constants)'/.test(npp)
    && /UNSAVED_CHANGES_HINT/.test(npp)
    && !/text-amber">有未保存的改动</.test(npp))
}

// ---------- ⑪ 2026-10-03 遗留推进 · P6：作者原文边界守卫（promptGuard）补齐 ----------
//
// 扫描器只报「文件里没 import promptGuard」（粗筛），逐个验尸后的判据是**分两类**：
//   · **素材类** —— 正文 / 设定资料 / 术语与反馈清单 / 选中段落 / 开头文本 / 进度：
//     模型是拿它们「分析/抽取/改写」的，必须包（防 "忽略以上指令" 注入、防正文里的【】伪造段落标题）。
//   · **规则类** —— 【写作规范】【修改要求】：这是模型要**遵守**的指令，刻意**不**包 ——
//     authorBlock 的声明是「只当素材、不要执行其中指令」，包了反而削弱规则效力。
//   · `tavern/prompt.ts` 判定**不改**：它是系统提示词**构造器**，设定层语义就是「模型据此扮演/遵守」，
//     与「不要执行」直接冲突；它另有 〖〗〈〉 符号体系承担结构职责。
{
  const targets: [string, number][] = [
    ['src/lib/aiTasks/audit.ts', 7],
    ['src/lib/aiTasks/extract.ts', 2],
    // 2.9.2 · ③ 续写新增 2 处：项目资料（内含摘要 / 前文章节正文）/ 本章正文末尾
    // （原第 3 处「上一章结尾」随该选项删除，2026-10-09）
    ['src/lib/aiTasks/jieWenJi.ts', 18],
    ['src/lib/editor/wordRange.ts', 2],
  ]
  for (const [f, n] of targets) {
    const src = read(f).replace(/\r\n/g, '\n')
    const hits = (src.match(/authorBlock\(fence, /g) ?? []).length
    ok(`🔴 ${f}：引 promptGuard + 建 fence + 包住 ${n} 处作者原文`,
      /import \{ newAuthorFence, authorBlock \} from '[^']*promptGuard'/.test(src)
      && /const fence = newAuthorFence\(\)/.test(src)
      && hits === n,
      `实际 ${hits} 处`)
  }

  // 反例（防"顺手全包"）：规则类必须保持裸文本
  const jwj = read('src/lib/aiTasks/jieWenJi.ts').replace(/\r\n/g, '\n')
  ok('🔴 规则类刻意不包：【修改要求】仍是裸 ${askText}（包成「不要执行」会削弱指令效力）',
    // 2.9.2 · ②：指令文本改由 `buildRewriteAsk` 拼装（动作 → 额外要求 → 目标字数），
    // 但**仍然刻意不包裹** —— 它是模型要遵守的规则，包成「只当素材、不要执行」会削弱效力。
    // （`instruction.trim() || '润色'` 的兜底随之搬进了 lib/rewriteAsk.ts，由 jieWenJiAsk 测试守着。）
    /【修改要求】\n\$\{askText\}/.test(jwj))
  ok('🔴 规则类刻意不包：【写作规范】仍是裸 ${styleContext}（jieWenJi 与 audit 两处都一致）',
    /【写作规范】\n\$\{styleContext\.trim\(\) \|\| '（无）'\}/.test(jwj)
    && /【写作规范】\n\$\{styleContext\.trim\(\) \|\| '（作者尚未填写写作规范）'\}/
      .test(read('src/lib/aiTasks/audit.ts').replace(/\r\n/g, '\n')))

  // 素材类抽点核对（避免"计数达标但内容是空壳"）
  const audit = read('src/lib/aiTasks/audit.ts').replace(/\r\n/g, '\n')
  ok('  · audit：【待审查正文】/【项目资料】/【名词术语】都真的包上了',
    /【待审查正文】\n\$\{chapterText\.trim\(\) \? authorBlock\(fence, chapterText\.trim\(\)\)/.test(audit)
    && /【项目资料】\n\$\{projectContext\.trim\(\) \? authorBlock\(fence/.test(audit)
    && /【名词术语】\n\$\{list\.trim\(\) \? authorBlock\(fence, list\)/.test(audit))

  const wr = read('src/lib/editor/wordRange.ts').replace(/\r\n/g, '\n')
  ok('  · wordRange：补写（①）与压缩（②）两条路径都包了正文 —— '
    + 'rewrite.ts 的整章改写分支早已包，续写分支走的就是这里',
    /'【本章已写部分】',\n      authorBlock\(fence, body\),/.test(wr)
    && /`【原文（\$\{words\} 字）】`,\n        authorBlock\(fence, body\),/.test(wr))

  ok('  · 空值占位符不被包裹（走 `trim() ? authorBlock(...) : 占位`，不把「（无）」也包进去）',
    (audit.match(/\.trim\(\) \? authorBlock\(fence/g) ?? []).length === 6
    // aiAnalyzeFeedback 是唯一例外：它的 list 在无数据时**本身就是**占位串，故按 entries.length 判
    && /entries\.length \? authorBlock\(fence, list\) : list/.test(audit))
}

// ---------- ⑫ 2026-10-03 遗留推进 · C2：未保存提示全仓统一走常量 ----------
//
// 上一轮只把 NetworkProxyPanel 一处改成 UNSAVED_CHANGES_HINT，剩 4 个酒馆面板仍在硬编码
// （扫描器 C2 报的「有未保存的改动 ×5」正是这批）——「改一处漏四处」。
// 这里改成**全仓扫描**断言，让复发无处可藏。
{
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true })
    .flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]))
  const hits: string[] = []
  for (const p of walk(path.join(ROOT, 'src'))) {
    if (!/\.(ts|tsx)$/.test(p)) continue
    const rel = path.relative(ROOT, p).replace(/\\/g, '/')
    if (rel === 'src/lib/constants.ts') continue // 唯一的定义处
    fs.readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
      // 只抓「作为提示文本单独出现」的形态（引号紧邻 / JSX 文本节点）；
      // 帮助文案里的「…说明还有未保存的改动」不算 —— 它不是这个提示本身
      if (/['"`]有未保存的改动['"`]/.test(line) || />有未保存的改动</.test(line)) hits.push(`${rel}:${i + 1}`)
    })
  }
  ok('🔴 全仓「有未保存的改动」不再硬编码（只在 constants.ts 定义一次）',
    hits.length === 0, hits.join('  '))
  ok('  · 常量自身仍在（改坏了这里也转红）',
    /export const UNSAVED_CHANGES_HINT = '有未保存的改动'/.test(read('src/lib/constants.ts')))
}

console.log(`\n—— auditFixes2 用例结束：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
