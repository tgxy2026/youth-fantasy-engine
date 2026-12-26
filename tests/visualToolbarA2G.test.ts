/**
 * 视觉巡检 A–G 闸（2026-10-18 拍板落地）
 *
 * 巡检报告 §三 的 8 条（H 不改），主人拍板「A 修改 + 其余按推荐」后全部落地。
 * 这一闸钉住每条的**关键结构判据**，防止后续改动悄悄改回去：
 *   A 正文列保底 + 「铺满/限宽」开关只在宽列显示（窄列下它是点了没反应的死开关）
 *   B 「导入/导出/清空全部」收进「更多」菜单（清空全部不许再常驻红按钮）
 *   C 表格横向溢出时的右侧渐隐提示
 *   D 说明段落字号 11px（badge / 序号 / 代码块刻意保留 10px，别误伤）
 *   E 表单型页签全宽填充（2026-11-24 起：去居中限宽，留白走 App 外层统一 padding）
 *   F 人物文件夹头的关系摘要 chips
 *   G 编号类列单元格不折行 + 默认 148（兼容四级编号）
 */
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

let pass = 0
let fail = 0
const ok = (name: string, cond: boolean, extra = '') => {
  if (cond) {
    pass++
    console.log(`PASS ${name}${extra ? ' :: ' + extra : ''}`)
  } else {
    fail++
    console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`)
  }
}

// ---------- A 正文列保底 + 铺满开关 ----------
{
  const model = read('src/components/editor/useEditorLayout.ts')
  ok('A 正文列保底常量在位（MAIN_MIN_W=560 / SEARCH_MIN_W=280）',
    model.includes('const MAIN_MIN_W = 560') && model.includes('const SEARCH_MIN_W = 280'))
  ok('🔴 A 检索栏只压渲染宽度、不写回 localStorage（偏好原样保留）',
    model.includes('const searchPaneW') && model.includes('Math.min(searchPane.size,'))
  ok('🔴 A 铺满开关判据：正文列 ≥900px 才显示（<768 时 max-w 不生效=死开关）',
    model.includes('const showPageWide = mainColW >= 900'))
  ok('🔴 A wrapRef 测宽 effect 依赖必须带 loaded（[] 会在 LoadingState 阶段拿空 ref 后永久失效）',
    /const ro = new ResizeObserver\(read\)\s+ro\.observe\(el\)\s+return \(\) => ro\.disconnect\(\)\s+\}, \[loaded\]\)/.test(model))

  const editor = read('src/components/editor/NovelEditor.tsx') + '\n' + read('src/components/editor/NovelEditorSidePanes.tsx') + '\n' + read('src/components/editor/NovelEditorStatusBar.tsx')
  const sidePanes = read('src/components/editor/NovelEditorSidePanes.tsx')
  const statusBar = read('src/components/editor/NovelEditorStatusBar.tsx')
  ok('A 三栏容器挂上 wrapRef', /<div ref=\{wrapRef\} className="flex h-full page-enter overflow-hidden">/.test(editor))
  ok('A 检索栏渲染宽度用保底后的 searchPaneW', sidePanes.includes('width: searchPaneW, minWidth: searchPaneW'))
  ok('🔴 A 铺满按钮包在 showPageWide 条件里（窄列不渲染）',
    /\{showPageWide && \(\s*<Button variant="bare"\s+onClick=\{\(\) => \{ const v = !pageWide/.test(statusBar))
}

// ---------- B 更多菜单 ----------
{
  const sheet = read('src/components/sheets/TableSheet.tsx')
  ok('B TableSheet 已接入 TableMoreMenu', /import TableMoreMenu(?:, \{ type MoreMenuItem \})? from '@\/components\/sheets\/TableMoreMenu'/.test(sheet) && sheet.includes('<TableMoreMenu items={moreItems} />'))
  ok('🔴 B 清空全部不再常驻为 danger 按钮（危险色不常驻）', !sheet.includes('variant="danger"'))
  ok('B 导入 / 导出按钮已从工具条移除（收进菜单）',
    !/<FileDown size=\{14\} \/> 导入/.test(sheet) && !/<FileUp size=\{14\} \/> 导出/.test(sheet))

  const menu = read('src/components/sheets/TableMoreMenu.tsx')
  ok('B 菜单危险项常态中性、hover 才染红', menu.includes("'text-ink-400 hover:text-danger hover:bg-danger/10'"))
  ok('B 空菜单不渲染（母表不留一个点开是空的「更多」）', menu.includes('if (items.length === 0) return null'))
}

// ---------- C 右缘渐隐 ----------
{
  const sheet = read('src/components/sheets/TableSheet.tsx')
  ok('C 滚动容器挂 onScroll 同步提示', sheet.includes('onScroll={syncScrollHint}'))
  ok('C 渐隐条只在还有内容时出现（pointer-events-none 纯装饰）',
    /scrollHint && \(\s*<div\s+aria-hidden\s+className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l/.test(sheet))
}

// ---------- D 说明段落字号 ----------
{
  // 说明段落（text-10 + leading-relaxed + ink-500/600 的组合）应已全部升到 11px；
  // badge / 序号 / 代码块（text-10 但无 leading-relaxed，或 ink-400 的 pre）刻意保留。
  const files = [
    'src/components/tavern/TavernControlAdvanced.tsx',
    'src/components/tavern/TavernControlBasics.tsx',
    'src/components/tavern/TavernControlModes.tsx',
    'src/components/tavern/TavernWorld.tsx',
    'src/components/audit/CheckTools.tsx',
    'src/components/settings/AIConfigPanel.tsx',
    'src/components/editor/DraftBits.tsx',
  ]
  for (const f of files) {
    const src = read(f)
    ok(`D ${f.split('/').pop()} 不再有 10px 说明段落`,
      !/text-10 leading-relaxed text-ink-[56]00/.test(src) && !/text-10 text-ink-[56]00 leading-relaxed/.test(src))
  }
  // 2026-11-24 主人拍板改版：三页去掉居中限宽、全宽填充右侧窗口；左右留白交回 App 外层
  // 统一 padding（与其他页一致），故这里钉「根节点 w-full 且无 mx-auto / max-w」。
  const creative = read('src/components/creative/CreativeWritingPanel.tsx')
  ok('E 创意写作全宽填充（根 w-full、无居中限宽）', creative.includes('className="w-full"') && !/mx-auto|max-w-/.test(creative))
  const bookbreak = read('src/components/bookbreak/BookBreakPanel.tsx')
  ok('E 一键拆书全宽填充（根 w-full、无居中限宽）', bookbreak.includes('className="w-full"') && !/mx-auto|max-w-/.test(bookbreak))
  const tavernControl = read('src/components/tavern/TavernControl.tsx')
  ok('E 控制面板全宽填充（根 w-full、无居中限宽）', tavernControl.includes('className="w-full space-y-4"') && !/mx-auto|max-w-/.test(tavernControl))
  const app = read('src/App.tsx')
  ok('E 三页左右留白与其他页同源（外层 padding 只豁免编辑器）', app.includes("${isEditor ? '' : 'p-3 @min-[40rem]/workspace:p-6 @min-[64rem]/workspace:p-8'}"))
}

// ---------- F 关系摘要 ----------
{
  const rel = read('src/components/sheets/TableRelationGroups.tsx')
  ok('F 文件夹头补关系摘要 chips（关系类型去重）',
    rel.includes('const relTypes') && rel.includes('relTypes.slice(0, 3)'))
  ok('F 超出 3 个折叠成 +N（title 里能看全）',
    rel.includes("relTypes.length > 3") && rel.includes('relTypes.slice(3).join'))
}

// ---------- G 编号列不折行 ----------
{
  const shared = read('src/components/sheets/tableSheetShared.tsx')
  ok('G CellTextarea 支持 nowrap（编号是不可分割的标识）', shared.includes('nowrap') && shared.includes("'whitespace-pre'"))
  const row = read('src/components/sheets/TableSheetRow.tsx')
  ok('G 编号 / 章节号列启用 nowrap', row.includes('nowrap={isCodeLikeCol(col.name)}') && row.includes("n === '章节号'"))
  const model = read('src/components/sheets/useTableSheetModel.ts')
  ok('G 编号列默认宽 130 → 148（兼容四级编号）', model.includes("if (col.name === '编号' || col.name === '章节号') return 148"))
}

// ---------- A4 语义色归位 + 裸图标标签（3.5.1） ----------
{
  const bookbreak = read('src/components/bookbreak/BookBreakPanel.tsx')
    + read('src/components/bookbreak/BookBreakInputSections.tsx')
    + read('src/components/bookbreak/BookBreakRunBar.tsx')
  ok('A4 导入建议用 ⓘ（信息提示不再借 ⚠️ 冒充危险）',
    bookbreak.includes("advice.level === 'ok' ? '✓ ' : 'ⓘ '"))
  ok('A4 截断提示用 ⓘ', bookbreak.includes('ⓘ 超出处理上限'))
  ok('🔴 A4 负向：信息性提示不许退回 ⚠️',
    !bookbreak.includes("'⚠️ '") && !bookbreak.includes('⚠️ 超出处理上限'))
  ok('A4 真实失败 / 中止仍保留 danger（红色专款专用）',
    bookbreak.includes('variant="danger"') && bookbreak.includes('text-danger'))

  const part1 = read('src/lib/schemaTabs/part1.ts')
  const part2 = read('src/lib/schemaTabs/part2.ts')
  ok('A4 角色字段说明不再带 ⚠️',
    !part1.includes('⚠️ 选多个势力') && !part1.includes('⚠️ 多个势力'))
  ok('A4 设定页签 tips 不再带与界面重复的 ⓘ / ⚠️ 字形',
    !/'ⓘ /.test(part2) && !/'⚠️ /.test(part2))
  ok('A4 信息性说明保留中性图标（字段说明用 ⓘ，tips 由界面渲染 Info）',
    part1.includes('ⓘ 选多个势力时') &&
    // 3.7.5（Q-06）：tips 统一收进 PageInfoNotes，图标由这个共享组件渲染
    read('src/components/common/PageInfoNotes.tsx').includes('<Info size={11}'))

  const cal = read('src/components/common/CalendarRuleModal.tsx')
  ok('A4 历法规则说明用 ⓘ', cal.includes('ⓘ 改这项') && !cal.includes('⚠️ 改这项'))
  const bookver = read('src/components/app/BookVersionPanel.tsx')
  ok('A4 版本体检的提醒项用 ⓘ', bookver.includes('text-amber/90">ⓘ {w.title}'))

  const sheet = read('src/components/sheets/TableSheet.tsx')
  ok('🔴 A4 工具栏清空有可见文字（不再是裸 🗑）', /<Trash2 size=\{13\} \/> 清空/.test(sheet))
  ok('A4 清空键带 aria-label + tooltip',
    sheet.includes('aria-label={`清空「${tab.name}」中所有 ${rows.length} 条记录`}') &&
    sheet.includes('title={`清空「${tab.name}」中所有 ${rows.length} 条记录（会先问你一次，删了不可恢复）`}'))
  ok('A4 清空键常态中性、hover 才红（危险色不常驻）',
    sheet.includes('text-ink-400 hover:text-danger hover:border-danger/40'))
  ok('A4 关系行删除键有可读 aria-label',
    read('src/components/sheets/TableRelationGroups.tsx').includes('aria-label="删除此条关系"'))
  ok('A4 表格行删除键有可读 aria-label',
    read('src/components/sheets/TableSheetRow.tsx').includes('aria-label="删除此行"'))
}

// ---------- H 平板与窄窗口 ----------
{
  const app = read('src/App.tsx')
  const nav = read('src/components/app/WorkspaceSidebar.tsx')
  const sidebar = read('src/components/app/Sidebar.tsx')
  const editor = read('src/components/editor/NovelEditor.tsx') + '\n' + read('src/components/editor/NovelEditorSidePanes.tsx') + '\n' + read('src/components/editor/NovelEditorStatusBar.tsx')
  const css = read('src/index.css')
  ok('H 主内容允许缩小并提供实际宽度容器', app.includes('@container/workspace min-w-0'))
  ok('H 窄窗口导航同时考虑界面缩放', nav.includes('window.innerWidth / currentUiZoom()') && nav.includes('width < 900'))
  ok('H 导航抽屉关闭后仍订阅后台任务', nav.includes('!open && <div className="hidden">{sidebar}</div>'))
  ok('H 抽屉导航与界面设置都有明确入口', nav.includes('打开项目菜单') && nav.includes('界面与数据设置'))
  ok('H 设置入口展开工具栏并滚到可操作区域', sidebar.includes('setFooterCollapsed(false)') && sidebar.includes('scrollIntoView'))
  ok('H 窄窗口章节和检索保留可打开的抽屉', editor.includes('title="章节目录"') && editor.includes('title="设定检索"') && editor.includes('chapterCompact && !active'))
  ok('H 正文状态栏控件可以横向滚动到达', editor.includes('overflow-x-auto overflow-y-hidden [&>*]:shrink-0'))
  ok('H 目录和详情按内容区宽度重排', css.includes('@container workspace (width < 40rem)') && css.includes('[data-master-detail]'))
  ok('H 桌面窗口允许常规平板宽度', read('electron/main.cjs').includes('minWidth: 768'))
}

console.log(`\n视觉巡检 A–H 闸: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exitCode = 1
