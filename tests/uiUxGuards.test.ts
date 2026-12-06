// ============ 界面 UX 护栏（2026-09-20 六维审计 F1 + 文案一致性） ============
//
// 这两类问题都**不是**功能 bug：
//   · F1 的「缺就绪守卫」—— 点了确实有 catch → toast 兜底，只是"点了才知道不行"；
//   · 文案类 —— 只是措辞／与实现略有出入。
// 但都属于"用户能直接感到别扭"的一类，且**极容易在后续改动里悄悄回退**
// （回退后不会有任何报错，界面照常工作）。静态断言成本极低，所以钉住。
import fs from 'node:fs'
import path from 'node:path'
import { readSchemaModule } from './sourceScan'

const ROOT = process.cwd()
const read = (rel: string) => {
  const p = path.join(ROOT, rel)
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''
}

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

console.log('\n—— uiUxGuards 用例开始 ——')

// ---------- ① AI 入口的就绪守卫（F1，只给「判据一致」的三处加） ----------
//
// 🔴 加守卫的前提是**判据与真实调用链一致**，否则会误禁（比不加更糟：用户以为功能坏了）。
//    这三处都只走 `requireActiveProvider()`（全局活动模型），与 `useAIReady` 的判据相同：
//      · AIOrganize      → aiTasks/organize.ts
//      · AITemplateFill  → ai.ts aiCompleteTemplate
//      · BookBreakPanel  → aiTasks/extract.ts + formSummary.ts
{
  const cases: [string, string][] = [
    ['src/components/ai/AIOrganize.tsx', '开始整理'],
    ['src/components/ai/AITemplateFill.tsx', '生成补全'],
    ['src/components/bookbreak/BookBreakPanel.tsx', '开始抽取'],
  ]
  for (const [file, label] of cases) {
    const s = read(file)
      + (file.includes('BookBreakPanel') ? read('src/components/bookbreak/BookBreakRunBar.tsx') : '')
    ok(`🔴 ${label}：未配置模型时预先禁用（useAIReady）`,
      /const \{ ready: aiReady \} = useAIReady\(\)/.test(s), file)
    // 3.5.5：ACP 也是合法运行模式，就绪判据允许从 !aiReady 换成 !writingReady。
    // 🔴 但换成 writingReady 就必须真从 useAcpWriting 推导 —— 否则只是改个变量名，
    //    守卫放过去、机器上按钮又能点了，正是这条断言当初要防的事。
    const viaWriting = /disabled=\{[^}]*!writingReady[^}]*\}/.test(s)
    ok(`  · ${label}：禁用条件里带就绪判据（!aiReady 或 !writingReady）`,
      /disabled=\{[^}]*!(?:aiReady|writingReady)[^}]*\}/.test(s), file)
    if (viaWriting) {
      ok(`  · ${label}：writingReady 由 useAcpWriting 推导`,
        /const acpWriting = useAcpWriting\(\)/.test(s)
        && /const writingReady = (?:acpWriting \? acpWriting\.ready : aiReady|aiReady \|\| !!acpWriting\?\.ready)/.test(s), file)
    }
    // 3.5.6：统一提示有两条分支（ACP 已配置 → 去连 Agent），只要是同一来源即可
    ok(`  · ${label}：禁用时给出统一提示（AI_DISABLED_HINT / blockedHint）`,
      /AI_DISABLED_HINT|blockedHintFor|blockedHint/.test(s), file)
  }
}

// ---------- ② 不该加全局守卫的两处 —— 防"顺手补上"造成误禁 ----------
//
// 🔴 这两处的模型来源**不是全局活动模型**，用 useAIReady 守卫会把「配置有效」的场景禁掉：
//    · InterviewChat：实际发请求的是调用方给的 `callChat`（酒馆用会话指定的模型）；
//    · TavernFree：酒馆可指定自己的面板默认模型（defaultProviderId）而全局活动模型为空。
//
// ⚠️ 但「不许用全局判据」不等于「干脆别加守卫」—— 那会退回 F1 原意（点了才知道不行）。
//    所以这里同时要求：酒馆这条链**必须有一个同源的替身判据**（`useTavernReady`），
//    并有自己的单测（tests/tavernReady.test.ts，含负面对照）证明它读的是酒馆那条链。
{
  ok('🔴 InterviewChat 不加全局就绪守卫（模型由调用方 callChat 决定，加会误禁酒馆场景）',
    !/useAIReady/.test(read('src/components/creative/InterviewChat.tsx')))
  ok('🔴 TavernFree 不加全局就绪守卫（酒馆可指定自身 provider，加会误禁）',
    !/useAIReady/.test(read('src/components/tavern/TavernFree.tsx')))
  // ⚠️ 只查 `useTavernReady.ts` 里**有没有 import** 全局 hook（而不是全文出现该词）——
  //    它的文件头注释**必须**能解释"为什么不要用那个"，写成全文禁词会把说明本身判违规。
  const readyHook = read('src/components/tavern/useTavernReady.ts')
  ok('🔴 酒馆就绪守卫走的是**自己的** provider 链（useTavernReady），而非删掉守卫了事',
    /useTavernReady/.test(read('src/components/tavern/useTavernFreeModel.tsx'))
    && /export function useTavernReady/.test(readyHook)
    && !/from '[^']*useAIReady'/.test(readyHook))
  ok('🔴 就绪判据与真实发请求同源（都经 resolveTavernProvider 的三层兜底链）',
    /resolveTavernProvider/.test(read('src/lib/tavern/provider.ts'))
    && /export async function checkTavernReady/.test(read('src/lib/tavern/provider.ts')))
}

// ---------- ③ 文案一致性 ----------
{
  ok('🔴 界面不再出现已下线的「便携版」字样',
    !/便携版/.test(read('src/components/settings/SearchSettingsPanel.tsx')))

  // ⚠️ 3.0 目录整理（G3）：这几张表已按领域进子目录，路径要带上新目录名。
  const saveTitles = ['world/CharacterSheet', 'sheets/FormSheet', 'sheets/TableSheet']
    .map(f => read(`src/components/${f}.tsx`))
  // 3.8.4 · C1/F5：保存按钮与提示文案随页头拆进 OutlineHeader
  const outlineSave = read('src/components/outline/OutlineSheet.tsx') + '\n' + read('src/components/outline/OutlineHeader.tsx')
  // 3.3.0: a manual page submission may precede the real file write. Keep the legacy wording
  // for unmigrated pages and require the migrated page to distinguish the two receipts.
  ok('🔴 保存空态保留明确说明；大纲区分本页提交与实际存储确认',
    saveTitles.every(s => !/无未保存修改/.test(s) && /无未保存的改动/.test(s))
    && /本页无待提交修改；实际存储状态见存储区/.test(outlineSave)
    && !/\(dirty \? '保存' : '已保存'\)/.test(outlineSave))

  ok('🔴 「本章写作简报」口径统一（PlotCanvas 不再叫「灵感简报」）',
    !/灵感简报/.test(read('src/components/outline/PlotCanvas.tsx')))

  ok('🔴 用户可见处不再出现「占位 / 待替换」这类开发期字样',
    // 🔴 读**整个 schema 模块**（门面 + 段文件）：只读门面时这条「不含」断言恒真 = 什么都没测
    !/占位|待替换/.test(readSchemaModule())
    && !/占位内容/.test(read('src/components/app/AboutPage.tsx'))
    && !/待作者替换/.test(read('src/components/app/AboutPage.tsx'))
    && !/示例占位（/.test(read('src/components/app/AboutPage.tsx')))

  // 2.8.0：致谢名单换成真实打赏者 —— 防「示例小说角色名被抄回去」+ 钉住排序说明。
  // 🔴 不断言具体人名：名单会随打赏增长，钉死名字会让「加一位打赏者」变成改测试。
  ok('🔴 致谢名单为真实名单（不再出现示例小说角色名），说明写「按打赏时间排序」',
    !/萧炎|韩立|徐凤年|斗破苍穹|凡人修仙传/.test(read('src/components/app/AboutPage.tsx'))
    && /致谢名单按照打赏时间排序/.test(read('src/components/app/AboutPage.tsx')))

  // 3.8.4 · C1/F5：新建表单与编辑弹窗已拆出 ProjectHub，两块必选说明分别落在两个子组件里
  ok('🔴 ProjectHub 的必选说明与 FEATURE_TIER 一致（拆书 / 创意写作可取消）',
    /拆书与创意写作默认不勾选/.test(read('src/components/app/ProjectCreateForm.tsx')))

  // 2.8.0：「关于打赏」由 default 升 locked；2026-11-12 又从「运营维护」移到「工作面板」——
  // 两处必选说明都要跟上（防「改了档位 / 分组却忘改说明文案」）
  ok('🔴 ProjectHub 的两处必选说明都把「关于打赏」写在工作面板组下',
    /工作面板里的「写作面板 \/ 模型设置 \/ 使用指南 \/ 关于打赏」/.test(read('src/components/app/ProjectCreateForm.tsx'))
    && /工作面板里的写作面板 \/ 模型设置 \/ 使用指南 \/ 关于打赏/.test(read('src/components/app/ProjectEditDialog.tsx')))

  // 2026-11-12：主人要求移动分组后仍是「默认锁定、无法取消、强制显示」
  ok('🔴 关于打赏属工作面板组且仍为 locked（自定义项目不可取消）',
    /id: 'about', name: '关于打赏', group: '工作面板'/.test(read('src/lib/schemaTabs/part3.ts'))
    && /about: 'locked'/.test(read('src/lib/schema.ts')))
  ok('🔴 锁定项在自定义项目里恒可见（老项目也不会凭空少页签）',
    /if \(LOCKED_IDS\.includes\(tabId\)\) return true/.test(read('src/lib/schema.ts')))

  // 接线闸：迁移若不挂在启动期，老项目永远补不上（静默失效，界面上一辈子看不到那个页签）
  ok('🔴 「必选模块同步」确实挂在 App 启动期（否则老项目永远补不上）',
    /await db\.migrateLockedFeatures\(LOCKED_IDS\)/.test(read('src/App.tsx')))
}

// ---------- 2026-09-20 晚间：列宽拖拽崩溃（老大报障）+ 卡片文案参数化 ----------
{
  // 报障原文：TypeError: Cannot read properties of null (reading 'col') @ 打开表格页签调列宽。
  // 根因：setColWidths 的 updater 是**延迟执行**的（React 在渲染阶段才调用），
  // 到那时 mouseup 早已把 dragRef.current 置空，而 updater 里还写 [dragRef.current!.col]。
  // ⚠️ `!` 只是 TS 断言、编译后没有运行时保护 ——「上一步 if 判过非空」救不了下一步。
  const tsModel = read('src/components/sheets/useTableSheetModel.ts')
  // ⚠️ 判据要精确到 **updater 那一行**：文件注释里刻意保留了反例写法（`[dragRef.current!.col]`）
  // 来解释历史 bug，宽泛正则会把注释本身也算成违规（第一版就这么假 FAIL 了一次）。
  ok('🔴 列宽 updater 用的是同步捕获的局部量（而非延迟读取的 dragRef.current）',
    /setColWidths\(prev => \(\{ \.\.\.prev, \[d\.col\]: w \}\)\)/.test(tsModel)
    && !/setColWidths\(prev => \(\{ \.\.\.prev, \[dragRef\.current!?\.col\]/.test(tsModel))
  ok('🔴 拖拽上下文在回调开头就同步捕获（范式同 useSvgPanZoom / PlotCanvas）',
    /const d = dragRef\.current[\s\S]{0,40}if \(!d\) return/.test(tsModel))

  // 起因：CharacterSheet 从 1.x 起只服务角色卡、文案里写死了「角色」；
  // 2.3.0 新增「其他设定」（世界构建组，卡片型）后同一组件也服务非角色卡片表，
  // 于是「新建角色 / 请输入角色姓名」全成了错话（老大实测：功能没问题，文案全是新建角色）。
  const cs = [
    'src/components/world/CharacterSheet.tsx',
    'src/components/world/useCharacterCardTemplate.ts',
    'src/components/world/CharacterSheetDialogs.tsx',
  ].map(read).join('\n')
  ok('🔴 CharacterSheet 的卡片文案按页签参数化（照 OutlineSheet 的 noun 范式）',
    /const isCharTab = tab\.group === '角色管理'/.test(cs) && /const noun = isCharTab/.test(cs))
  // ⚠️ 同样要精确：注释里举例提到过「新建角色」（用的是中文引号），那不算违规
  ok('🔴 新建按钮 / 改名弹窗不再写死「新建角色」',
    !/<Plus size=\{14\} \/> 新建角色/.test(cs) && !/'新建角色'/.test(cs) && !/'修改角色姓名'/.test(cs))
  ok('🔴 改名弹窗不再写死「请输入角色姓名」', !/请输入角色姓名/.test(cs))
  ok('🔴 删除确认不再写死「删除角色卡」', !/title: '删除角色卡'/.test(cs))
  ok('🔴 「隐藏已退场」只对角色卡渲染（非角色卡片表没有「人物状态」字段，开关点了也没用）',
    /\{isCharTab && \(/.test(cs))
}

// ---------- ⑨ 首启向导的模型配置与「模型设置 → 模型配置」同源（2026-10-11 主人反馈） ----------
//
// 起因：向导里曾各自维护一份「常用平台」短名单（QUICK_CLOUD / QUICK_LOCAL），
//   只摆 DeepSeek / 硅基流动 / 通义 / 智谱 / Kimi 五家 + 本地两家，其余十几个平台
//   （豆包 / MiniMax / 混元 / Groq / OpenRouter…）在首启里根本看不到；
//   且只有本地 Ollama 有「获取模型」按钮，云端平台没有「获取模型列表」入口。
// 这两点都属「与项目内模型配置不同步」，且很容易在后续改动里悄悄回退（回退后不报错）。
{
  const wa = read('src/components/app/WelcomeAISetup.tsx')
  ok('🔴 向导不再自建平台短名单（QUICK_CLOUD / QUICK_LOCAL 一律不得再出现）',
    !/QUICK_CLOUD|QUICK_LOCAL/.test(wa))
  ok('🔴 向导的平台预设直接取自共享常量 LOCAL_PRESETS / ONLINE_PRESETS（同源，改一处即可）',
    /const cloudPresets:\s*PlatformPreset\[\]\s*=\s*ONLINE_PRESETS/.test(wa)
    && /const localPresets:\s*PlatformPreset\[\]\s*=\s*LOCAL_PRESETS/.test(wa))
  ok('🔴 向导接了统一模型清单入口（listModelsFor），不只是本地 Ollama',
    /listModelsFor\(/.test(wa))
  ok('🔴 「获取模型列表」按钮对所有平台可见（不再用 isOllama 包住按钮）',
    /获取模型列表/.test(wa) && !/\{isOllama && \(\s*<Button[\s\S]{0,120}获取本地模型/.test(wa))
}

// ---------- ⑩ 「同排同 size」按钮红线（2026-10-12 主人反馈「并排按钮一高一矮」） ----------
//
// 起因：主人连着抓到三处**同排按钮高度不等**：
//   · AIPromptSettings：保存(sm=32px) / 还原出厂(xs=24px) —— 差 9px（源头，主人点名）；
//   · InspirationBox：清空勾选(xs) / 融合为情节卡(sm) 同一条 flex 行 —— 差 8px；
//   · FieldAliasDialog：全部恢复默认+取消(bare=无尺寸类，高度随内容≈20px) / 保存(sm=32px) —— 差 12px。
// 这三处都**不会报错**、功能照常，纯视觉问题，极容易在后续改动里再退化 ⇒ 静态钉住。
//
// 判据（与 Button.tsx 的 SIZE 基线一致）：
//   · SIZE 含 xs=h-6 / sm=h-8 / md=h-9 / lg=h-10；**bare / toggle-text 不带任何 size 类**；
//   · 同一条 `flex ... gap-*` 行里的 <Button>，要么都显式给 size，要么都给同一个 size。
// ⚠️ 只钉**已收敛的这三个文件**，不做全仓扫描 —— 全仓会命中大量"分组 footer"误报
//    （footerAlign="between" 左右两组本来就该各自成组），误报比不钉更糟。
{
  // ⚠️ 口径要点：只在**同一条 flex 行**内比较。全文件比较会把「展开全文(xs) 与 保存(sm)
  //    各自独占一行」「列表删除键(icon-danger 无 size) 与文字行」这类**不在同一行**的判成误报。
  //    实现：把文件按 `flex ... gap-` 开头的行切段，逐段收集该段内的 <Button> 标签并比 size。
  const targets: [string, string][] = [
    ['src/components/settings/AIPromptSettings.tsx', 'AI 提示词 保存/还原出厂'],
    ['src/components/creative/InspirationBox.tsx', '灵感盒 清空勾选/融合为情节卡'],
    ['src/components/sheets/FieldAliasDialog.tsx', '字段别名 恢复默认/取消/保存'],
  ]

  /**
   * 取一段 JSX 里所有 <Button ...> 开标签（含多行属性），返回 [标签文本, size|'']。
   *
   * 🔴 不能用 `<Button\b([^>]*)>` 这种朴素正则 —— 属性里 `onClick={() => x}` / `disabled={a > b}`
   *    都含 `>`，会在箭头函数处**提前截断**，导致后面的 `size="sm"` 扫不到 ⇒ 误报。
   *    实测踩到：FieldAliasDialog 第 171 行的 bare 按钮其 size 在下一行，被截断后判成 BARE。
   *    故手写扫描：逐字符前进，跳过引号内与 `{}` 内的内容，遇到**括号深度为 0 时的 `>`** 才收尾。
   */
  const sizesIn = (seg: string): [string, string][] => {
    const out: [string, string][] = []
    let i = 0
    while (true) {
      const start = seg.indexOf('<Button', i)
      if (start < 0) break
      let j = start + '<Button'.length
      let depth = 0
      let quote = ''
      let end = -1
      for (; j < seg.length; j++) {
        const c = seg[j]
        if (quote) { if (c === quote) quote = ''; continue }
        if (c === '"' || c === "'") { quote = c; continue }
        if (c === '{' || c === '(') { depth++; continue }
        if (c === '}' || c === ')') { depth--; continue }
        if (c === '>' && depth <= 0) { end = j; break }
        if (c === '<') break // 不是开标签（如 <ButtonXxx），防御
      }
      if (end < 0) break
      const attrs = seg.slice(start + '<Button'.length, end)
      const sz = /size="(xs|sm|md|lg)"/.exec(attrs)?.[1] ?? ''
      out.push([attrs.replace(/\s+/g, ' ').trim().slice(0, 80), sz])
      i = end + 1
    }
    return out
  }

  for (const [file, label] of targets) {
    const lines = read(file).split('\n')
    const bad: string[] = []
    for (let i = 0; i < lines.length; i++) {
      const head = lines[i]
      // 只认「同一条 flex 行」的容器起点
      if (!/className="[^"]*\bflex\b[^"]*\bgap-[^"]*"/.test(head)) continue
      const indent = head.match(/^\s*/)?.[0].length ?? 0
      // 🔴 口径：取「容器起点 → 缩进回落到 <= 容器缩进」的整段文本（**不按行缩进筛**）。
      //    为什么不能按缩进筛：多行属性标签里 `size="sm"` 往往缩进更深（如 14 格），
      //    按「= indent+2」筛会把 size 行丢掉 ⇒ 误判成 bare（实测踩到 FieldAliasDialog 行 171）。
      //    为什么能收敛误报：该段内只认 <Button 开标签，`sizesIn` 已能正确跳过 `=>` 等 `>`。
      const seg: string[] = []
      for (let j = i + 1; j < lines.length && j < i + 31; j++) {
        const ln = lines[j]
        if (ln.trim() && (ln.match(/^\s*/)?.[0].length ?? 0) <= indent) break
        seg.push(ln)
      }
      const btns = sizesIn(seg.join('\n'))
      if (btns.length < 2) continue
      const set = new Set(btns.map(b => b[1] || 'BARE'))
      // 允许：全部同 size；或全部 BARE。不允许：出现两种及以上不同值，
      // 尤其不许「BARE + 具体 size」混排（BARE 无尺寸类，高度随内容，必然不等高）。
      if (set.size > 1) {
        bad.push(`行${i + 1} {${[...set].join('+')}} :: ${btns.map(b => `${b[1] || 'bare'}`).join(',')}`)
      }
    }
    ok(`🔴 ${label}：同排按钮 size 必须一致（不许 BARE 与 xs/sm/md 混排）`,
      bad.length === 0, bad.join(' ｜ '))
  }

  // 反向对照：确认守卫真能抓到坏形态（同一 flex 行里 bare + sm 混排，必须判失败）
  const badSeg = `<div className="mt-2 flex items-center gap-2">
    <Button variant="bare" onClick={a}>取消</Button>
    <Button variant="primary" size="sm" onClick={b}>保存</Button>
  </div>`
  const badSet = new Set(sizesIn(badSeg).map(b => b[1] || 'BARE'))
  ok('  · 守卫自检：同一 flex 行内 bare + sm 混排确实被判失败（防守卫写成永真）',
    badSet.size > 1)
}

// ---------- ⑪ AIConfigPanel 列表态必须两栏铺满（2026-10-12 主人反馈「右侧全空白」） ----------
//
// 起因：列表态套了 `BODY = max-w-3xl`，宽屏（section 实测 1289px）下右侧留 440px 死区。
// 修法：列表态用 LIST_GRID 两栏且**不套 BODY**；编辑态（逐项纵向表单）才收窄。
// 这两条都很容易被"顺手统一宽度"改回去 ⇒ 钉住。
{
  const s = read('src/components/settings/AIConfigPanel.tsx')
  ok('🔴 列表态两栏栅格存在（LIST_GRID：grid + xl:grid-cols-[minmax(0,1fr)_20rem]）',
    /xl:grid-cols-\[minmax\(0,1fr\)_20rem\]/.test(s))
  ok('🔴 列表态不套 BODY（否则两栏被一起卡在左半边，右侧仍是死区）',
    /className=\{editing === null \? '' : BODY\}/.test(s))
  ok('  · 编辑态仍保留 BODY 收窄（逐项纵向表单需要易读行宽）',
    /BODY = 'max-w-3xl'/.test(s))
}

// ---------- ⑫ 定宽图标键不许塞文字（2026-10-12 主人反馈「去写作被压成竖排」） ----------
//
// 起因：Dashboard 的「去写作 / 去登记今日字数」用了 `variant="icon-amber"`——
//   它是**定宽图标键**（ICON_SIZE.sm = w-8 = 32px），文字塞进去宽度不够 ⇒ 一字一行竖着排。
// 判据：icon-amber / icon-danger / icon-muted 三个变体同一行标签里**不许出现中文文字**。
{
  const files = ['src/components/app/Dashboard.tsx', 'src/components/common/CalendarPicker.tsx']
  for (const f of files) {
    const s = read(f)
    const re = /<Button\b[^>]*variant="icon-(?:amber|danger|muted)"[\s\S]{0,300}?<\/Button>/g
    const offenders: string[] = []
    let m: RegExpExecArray | null
    while ((m = re.exec(s))) {
      // 标签体内出现中文（排除注释行）
      const inner = m[0].replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
      if (/[\u4e00-\u9fa5]/.test(inner)) offenders.push(inner.replace(/\s+/g, ' ').slice(0, 90))
    }
    ok(`🔴 ${f.split('/').pop()}：定宽图标键内不塞中文（会挤成竖排）`,
      offenders.length === 0, offenders.join(' ｜ '))
  }
  const s = read('src/components/app/Dashboard.tsx')
  ok('  · Dashboard 的文字型导航键走 bare + 显式 h-8',
    /variant="bare"[\s\S]{0,200}去写作/.test(s) || /去写作[\s\S]{0,200}h-8/.test(s))
}

// ---------- ⑬ 浮层定位必须折算界面缩放（2026-10-13 主人反馈「AI 伴写弹窗跑到鼠标右侧/到屏幕外」） ----------
//
// 起因：`<html style="zoom:X">` 会把内联 left/top/width **再乘一次 zoom**。
//   HelpPopover 用 getBoundingClientRect() 量到的已是【视觉像素】（zoom 1.08 时放大 8%），
//   直接写 style.left 被再乘 1.08 ⇒ 弹窗整体右移 ~8%，宽屏（自动 zoom 108%）下右缘超出触发键
//   107px、跑出屏幕/盖住正文。修法：量到的坐标一律除以 --ui-zoom 再算。
// 判据：HelpPopover 必须调用 currentUiZoom() 做折算；且 theme.ts 导出该函数。
{
  const hp = read('src/components/common/HelpPopover.tsx')
  ok('🔴 HelpPopover 必须按界面缩放折算定位（currentUiZoom）',
    /currentUiZoom\(\)/.test(hp))
  ok('🔴 视口边界 + rect 坐标都要除以缩放系数（window.innerWidth / z、b.right / z）',
    /window\.innerWidth\s*\/\s*z/.test(hp) && /b\.right\s*\/\s*z/.test(hp))
  const th = read('src/lib/settings/theme.ts')
  ok('🔴 theme.ts 导出 currentUiZoom（浮层定位的定点折算入口）',
    /export function currentUiZoom\(/.test(th))
  // 反向对照：确认守卫能抓到"不做折算"的坏形态（直接写 rect 值）
  const bad = 'const left = b.right - w; setPos({ left, top, w })'
  ok('  · 守卫自检：直接写 rect 值（未折算）确实被判定为坏形态',
    !/window\.innerWidth\s*\/\s*z/.test(bad) && /b\.right\s*-\s*w/.test(bad))

  // 🔴🔴 2026-10-13 六维审计补修：同一个根因**还漏了一处** —— 下拉浮层的公共定位函数。
  //    5 个下拉（CalendarSelect / CalendarPicker / CharacterSelect / CustomSelect / TableRefSelect）
  //    全部走 `computeDropdownPos`，而它原先一处折算都没有，注释还写着"缩放下依然正确"。
  //    ⇒ 宽屏（autoZoom 108%）下这些下拉同样整体右移 ~8%。这条守卫防它再退化。
  const dp = read('src/lib/app/dropdownPos.ts')
  ok('🔴 computeDropdownPos 必须折算界面缩放（foldPx + currentUiZoom）',
    /foldPx\(/.test(dp) && /currentUiZoom\(\)/.test(dp))
  ok('  · 守卫自检：不折算的旧写法会被判定为坏形态',
    !/foldPx\(/.test('const left0 = r.left\nconst top0 = r.top'))

  // 🔴 2026-11-15 工具栏改版（作者口径）：
  //    伴写从「工具 → 辅助创作」拆成颉文姬右侧的独立按钮；「本页指引」移到设定检索与专注之间；
  //    「工具」下拉只剩 整理与检查 / 版本与检索 / 写作视图 三组。
  const editor = read('src/components/editor/NovelEditor.tsx')
  const posOf = (needle: string) => editor.indexOf(needle)
  ok('🔴 「工具」下拉里不再有「辅助创作」分组', !/<h3[^>]*>辅助创作<\/h3>/.test(editor))
  ok('🔴 工具下拉只剩三组：整理与检查 / 版本与检索 / 写作视图',
    ['整理与检查', '版本与检索', '写作视图'].every(name => editor.includes(name)))
  ok('🔴 AI 伴写按钮排在颉文姬之后、本章资料之前',
    posOf('{companionTools}') > posOf('/> 颉文姬')
    && posOf('{companionTools}') < posOf('/> 本章资料'))
  // 2026-11-15：入口统一到左下角 —— 页头不再有「本页指引」，改为登记给侧栏
  ok('🔴 页头不再重复「本页指引」', !editor.includes('PageGuideButton'))
  ok('🔴 正文页把引导启动登记给侧栏', /registerSelfGuide\(EDITOR_ID/.test(editor))
  ok('🔴 设定检索图标方向：展开给左箭头（收起）、隐藏给右箭头（展开）',
    /searchVisible \? <PanelRightOpen size=\{14\} \/> : <PanelRightClose size=\{14\} \/>/.test(editor))
  // 🔴 3.6.1：速查文案原来把「本页指引」写在工具栏里 —— 与上面两条（入口已移左下角）
  //    自相矛盾，按当前界面拆成两段：工具栏列真实存在的按钮，另注「本页指引」在左下角侧栏。
  ok('工具栏速查文案已同步新顺序',
    editor.includes('颉文姬、AI 伴写、本章资料、设定检索与专注')
    && editor.includes('「本页指引」在左下角侧栏'))
  ok('🔴 伴写在上一句没回来时不再重复发（避免撞「操作在途」被熔断）',
    /if \(ghostBusy\) return/.test(read('src/components/editor/useNovelEditorGhost.ts')))

  // 🔴 2026-11-15（作者报障）：示范项目载入曾把九万多字预置正文记进码字排行。
  const seed = read('src/lib/app/seedData.ts')
  ok('🔴 示范项目写入章节必须在「不算日常写作」的抑制区间内',
    /withRankSuppressed\(async \(\) => \{[\s\S]{0,160}?db\.saveChapter/.test(seed))
  ok('  · 守卫自检：裸循环的旧写法会被判定为坏形态',
    !/for \(const ch of chs\) await db\.saveChapter\(ch\)\n\n/.test(seed))

  // 🔴 2026-11-15（A 方案）：登记预置字数 + 删除时冲抵，两头都得在
  const ledger = read('src/lib/community/rankLedger.ts')
  const projects = read('src/lib/db/projects.ts')
  ok('示范项目载入后登记预置字数并清零排行贡献', /settleSeedRank\(p\.id, chs\.map/.test(seed))
  ok('删除项目时对带登记标记的项目执行冲抵', /SEED_INJECTED_KEY, 0\)[\s\S]{0,120}?clearProjectRank\(id\)/.test(projects))
  ok('冲抵同时清账本行与待补记队列（队列在 localStorage，不随项目删）',
    /export function clearProjectRank[\s\S]{0,700}?delSettingFor\(projectId[\s\S]{0,300}?readPending\(\)[\s\S]{0,200}?writePending\(remain\)/.test(ledger))
}

// ---------- ⑦ 3.5.6 复核：已支持 ACP 的入口不得再按「API 模型就绪」禁用 ----------
//
// 背景（2026-11-15 复核发现）：任务层早就支持 `acpText`，但父级页面仍用 `!aiReady` 禁用按钮，
// 于是「零 API 配置 + ACP 已连接」的作者点不动这些 AI 入口 —— 单测全绿、真机上却不可用。
// 这里钉住：凡是底层任务支持 ACP 的入口，禁用/提示判据必须是写作就绪（API 或 ACP）。
{
  const cases: [string, string][] = [
    ['src/components/sheets/FormSheet.tsx', '表单 AI 新建 / 补全'],
    ['src/components/outline/OutlineSheet.tsx', '大纲 AI 新建 / 补全'],
    ['src/components/sheets/WorldSetSheet.tsx', '世界设定 AI 补全'],
    ['src/components/sheets/ParallelSetSheet.tsx', '平行设定 AI 补全'],
    ['src/components/world/CharacterSheet.tsx', '角色卡 AI 入口'],
    ['src/components/sheets/TableSheet.tsx', '表格 AI 整理 / 增行'],
    ['src/components/sheets/TableSheetRow.tsx', '表格行内 AI 补全'],
    ['src/components/sheets/TableRelationGroups.tsx', '关系分组行内 AI 补全'],
    ['src/components/app/Dashboard.tsx', '健康诊断'],
    ['src/components/editor/EditorModals.tsx', '编辑器 AI 校对'],
    ['src/components/tools/OptimizeTicketPanel.tsx', '优化工单逐章改写'],
    ['src/components/tools/TermDedupPanel.tsx', '术语 AI 查重'],
    ['src/components/ai/FeedbackAIPanel.tsx', '读者反馈 AI 分析'],
  ]
  for (const [file, label] of cases) {
    const s = read(file)
    // 去掉整行注释再判：这些文件里有「不要写成 disabled={!aiReady}」这类说明性注释
    const code = s.split('\n').filter(l => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n')
    ok(`🔴 ${label}：禁用/提示判据不再只看 API 就绪`,
      !/disabled=\{[^}]*!aiReady/.test(code) && !/title=\{[^}]*!aiReady/.test(code) && !/aiDisabledHint=\{!aiReady/.test(code), file)
  }
  // 投稿审核必须**保持**只看 API（它要求内容只在本机处理）
  ok('🔴 投稿审核界面仍按本地 API 就绪判断（不得换成 writingReady）',
    !/useWritingReady/.test(read('src/components/community/AdminPanel.tsx')))
}

// ============ 3.5.6 · 动态态文案与后台任务页（问题 01 / T1 / R02 / R03）============
//
// 这几条都是"平时看不见、真机触发后才暴露"的问题，静态审计扫不出来（拼接字符串、
// 状态机取词、运行态才渲染）。钉住它们，避免下次改动无声回退。
{
  const editorModals = read('src/components/editor/EditorModals.tsx')
  ok('校对停止按钮只表达动作（不再把「停止」与状态词拼成「停止文字校对中」）',
    /停止校对\s*</.test(editorModals) && !/停止\{meta\.running\}/.test(editorModals))
  ok('校对进行中的状态与进度单独一行（含「正在切分正文…」兜底，不出 0/0）',
    /meta\.running/.test(editorModals) && /正在切分正文…/.test(editorModals)
    && /st\.progress\.total > 0 \? `已完成/.test(editorModals))
  ok('颉文姬诊所的停止按钮不在总数未知时显示 (0/0)',
    /st\.progress\.total > 0 \? `（\$\{st\.progress\.done\}\/\$\{st\.progress\.total\}）` : ''/.test(read('src/components/jiewenji/JieWenJiClinic.tsx')))
  ok('优化工单的运行进度有 total>0 守卫（不出「已处理 0 / 0 章」）',
    /runProgress\.total > 0/.test(read('src/components/tools/OptimizeTicketPanel.tsx')))

  // R02：后台任务独立页签
  const part3 = read('src/lib/schemaTabs/part3.ts')
  const iModel = part3.indexOf("id: 'model-settings'")
  const iTask = part3.indexOf("id: 'task-center'")
  const iGuide = part3.indexOf("id: 'guide'")
  ok('「后台任务」页签存在且位于模型设置与使用指南之间',
    iTask > 0 && iModel > 0 && iGuide > 0 && iModel < iTask && iTask < iGuide)
  ok('「后台任务」档位为 locked（默认勾选、不可取消）',
    /'task-center': 'locked'/.test(read('src/lib/schema.ts')))
  ok('侧栏工具栏不再内嵌任务列表（避免折叠后藏起来 / 两处入口）',
    !/<TaskIndicator/.test(read('src/components/app/Sidebar.tsx')))
  ok('App 渲染「后台任务」页并挂全站任务提示桥',
    /activeTab === 'task-center'/.test(read('src/App.tsx')) && /<TaskNoticeBridge \/>/.test(read('src/App.tsx')))
  ok('任务页签有独立页面组件与空态说明',
    /后台任务/.test(read('src/components/app/TaskCenterPanel.tsx'))
    && /现在没有后台任务/.test(read('src/components/app/TaskCenterPanel.tsx')))
  ok('新页签注册了「本页指引」（否则页头本页指引点开是空的）',
    /tabId: 'task-center'/.test(read('src/lib/help/guides.ts')))

  // R03：优化工单按卷/按章选范围
  const panel = read('src/components/tools/OptimizeTicketPanel.tsx')
  ok('工单生成按所选范围传 chapterIds（不再永远全书）',
    /chapterIds: ids/.test(panel) && /scopeIds/.test(panel))
  ok('工单首帧进度用选中章数作 total（不再 0/0）',
    /ctx\.progress\(\{ done: 0, total: ids\.length \}\)/.test(panel))
  ok('工单结果只替换所选范围（其它范围条目保留）',
    /prev\.filter\(i => !scope\.has\(i\.chapterId\)\)/.test(panel))
  ok('工单单次上限 100 章且只提示不硬拦',
    /SCOPE_LIMIT = 100/.test(panel) && /超过建议上限/.test(panel) && !/disabled=\{gen\.running \|\| scopeIds\.size > SCOPE_LIMIT\}/.test(panel))
  ok('范围树默认只展开含选中章的卷（几千章不卡）',
    /activeVols/.test(panel) && /setCollapsedVols\(new Set\(groups\.filter\(g => !activeVols\.has/.test(panel))
}

console.log(`\n—— uiUxGuards 用例结束：${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
