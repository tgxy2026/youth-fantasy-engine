// ============ 跑团工作台 · 结构与可访问性闸（4.0 · Phase C C-5/C-6）============
//
// 钉住工作台重写后的硬约束：
//   ① RunPanel 仍持有页头、双栏空态盒（等高口径未回退）与四个引导锚点；
//   ② 子组件拆到 src/components/tavern/run/，单文件 < 400 行；外部导入路径不变；
//   ③ 无障碍：工具箱用 tablist/tab/tabpanel + 方向键；输入带 aria-label；错误用 role=alert 播报；
//   ④ 模型就绪只用 useTavernReady（禁 useAIReady）；不出现原生 prompt/confirm/alert；
//   ⑤ 3.9.5 的既有交互一个不少（复制战报 / 存档 / 回滚 / 撤销回滚 / 取消本轮 / 快捷动作 / 重命名）。
import fs from 'node:fs'
import path from 'node:path'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const ROOT = process.cwd()
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8').replaceAll('\r\n', '\n')
const lines = (p: string) => read(p).split('\n').length

console.log('—— runPanelA11y：跑团工作台结构与可访问性（4.0 Phase C）——')

const panel = read('src/components/tavern/RunPanel.tsx')
const runDir = path.join(ROOT, 'src/components/tavern/run')
const runFiles = fs.readdirSync(runDir).filter(f => /\.(ts|tsx)$/.test(f)).sort()
const srcOf = Object.fromEntries(runFiles.map(f => [f, read(`src/components/tavern/run/${f}`)]))
const allRun = Object.values(srcOf).join('\n')

// ---------- ① 入口与锚点 ----------
{
  ok('① RunPanel 仍有四个页面引导锚点',
    ['page-header', 'run-sessions', 'run-action', 'run-clues'].every(a => panel.includes(`data-guide="${a}"`)))
  ok('① 双栏布局容器与空态盒等高口径未回退',
    panel.includes('<div data-conversation-layout className="flex flex-1 min-h-0 gap-3 pt-3">')
    && panel.includes('h-full flex items-center justify-center text-center'))
  const BOX = 'rounded-lg border border-ink-700 bg-ink-850/30 p-4 text-12 leading-relaxed text-ink-400 h-full flex items-center justify-center text-center'
  ok('① 两个空态盒仍逐字同款（各出现一次）', panel.split(`className="${BOX}"`).length - 1 === 2)
  ok('① 顶部新建一局改为打开向导', panel.includes('setSetupOpen(true)') && panel.includes('<RunSetupDialog'))
  ok('① 保留行内重命名与删除入口', panel.includes('setRenaming(') && panel.includes('doDelete(') && panel.includes('renameRun('))
}
// ---------- ② 拆分与体量 ----------
{
  const expected = [
    'RunComposer.tsx', 'RunMessageList.tsx', 'RunOverviewBar.tsx', 'RunToolbox.tsx', 'RunSetupDialog.tsx',
    'RunClocksPanel.tsx', 'RunAgendaPanel.tsx', 'RunCluePanel.tsx', 'RunCompanionPanel.tsx',
    'RunSecretEndingPanel.tsx', 'RunScenarioPanel.tsx', 'runUi.ts',
  ]
  ok('② 工作台子组件齐全（12 个文件）', expected.every(f => runFiles.includes(f)), runFiles.join(','))
  const over = [...runFiles.map(f => `src/components/tavern/run/${f}`), 'src/components/tavern/RunPanel.tsx']
    .filter(f => lines(f) > 400)
  ok('② 子组件均 < 400 行（RunPanel < 500 行）', over.length === 0,
    over.map(f => `${f}:${lines(f)}`).join('；'))
  ok('② RunPanel 通过子组件渲染工作台',
    ['RunOverviewBar', 'RunComposer', 'RunMessageList', 'RunToolbox', 'RunSetupDialog'].every(c => panel.includes(`<${c}`) || panel.includes(`import ${c}`)))
  ok('② 外部入口路径不变（仍从 RunPanel 默认导出）', /export default function RunPanel\(\)/.test(panel))
}
// ---------- ③ 可访问性 ----------
{
  const box = srcOf['RunToolbox.tsx']
  ok('③ 工具箱为 tablist / tab / tabpanel 结构', box.includes('role="tablist"') && box.includes('role="tab"')
    && box.includes('role="tabpanel"') && box.includes('aria-selected') && box.includes('aria-controls'))
  ok('③ 页签支持左右方向键切换', box.includes('ArrowLeft') && box.includes('ArrowRight') && box.includes('onKeyDown'))
  ok('③ 六个工具箱页签齐全（场景 / 时钟 / 议程 / 线索 / 同伴 / 秘密·结局）',
    ['场景', '时钟', '议程', '线索', '同伴', '秘密·结局'].every(l => box.includes(`label: '${l}'`)))
  ok('③ 行动输入有 aria-label 与未就绪 role=status',
    srcOf['RunComposer.tsx'].includes('aria-label="你的行动"') && srcOf['RunComposer.tsx'].includes('role="status"'))
  ok('③ 校验错误用 role=alert 播报',
    srcOf['RunSetupDialog.tsx'].includes('role="alert"') && srcOf['RunScenarioPanel.tsx'].includes('role="alert"'))
  const labeled = ['RunSetupDialog.tsx', 'RunScenarioPanel.tsx', 'RunClocksPanel.tsx', 'RunAgendaPanel.tsx', 'RunCluePanel.tsx', 'RunCompanionPanel.tsx']
  ok('③ 各面板表单控件带 aria-label', labeled.every(f => srcOf[f].includes('aria-label=')))
  ok('③ 时钟状态不只靠颜色（数字文本 + 已满文字）',
    srcOf['RunClocksPanel.tsx'].includes('clockFillText(') && srcOf['RunClocksPanel.tsx'].includes('已满 · 考虑触发后果'))
}
// ---------- ④ 就绪守卫与禁用原生弹窗 ----------
{
  ok('④ 模型就绪只用 useTavernReady，不出现 useAIReady',
    panel.includes('useTavernReady(') && !/useAIReady/.test(panel))
  ok('④ 未就绪时禁用发送并给出可读原因',
    srcOf['RunComposer.tsx'].includes('disabled={!canSend}') && srcOf['RunComposer.tsx'].includes('readyNote')
    && panel.includes('模型尚未就绪'))
  const native = [...runFiles.map(f => `src/components/tavern/run/${f}`), 'src/components/tavern/RunPanel.tsx']
    .filter(f => /window\.(prompt|confirm|alert)\s*\(/.test(read(f)) || /(?<![.\w])prompt\s*\(/.test(read(f)))
  ok('④ 无原生 window.prompt / confirm / alert', native.length === 0, native.join('、'))
  ok('④ 清除场景卡走 confirmDialog', srcOf['RunScenarioPanel.tsx'].includes('confirmDialog('))
  ok('④ 提交按钮用共享 Button，弹窗用共享 Modal',
    srcOf['RunSetupDialog.tsx'].includes("from '@/components/dialogs/Modal'") && srcOf['RunSetupDialog.tsx'].includes("from '@/components/common/Button'"))
}
// ---------- ⑤ 既有交互保留 ----------
{
  ok('⑤ 复制战报 / 存档 / 回滚 / 撤销回滚保留',
    srcOf['RunOverviewBar.tsx'].includes('复制战报') && srcOf['RunOverviewBar.tsx'].includes('存档')
    && srcOf['RunOverviewBar.tsx'].includes('回滚') && srcOf['RunOverviewBar.tsx'].includes('撤销回滚')
    && panel.includes('doCopyReport') && panel.includes('doRollback'))
  ok('⑤ 快捷动作与实时难度预览保留（取自规则包）',
    srcOf['RunComposer.tsx'].includes('QUICK_ACTIONS') && srcOf['RunComposer.tsx'].includes('预判：')
    && srcOf['RunComposer.tsx'].includes('getRulePack('))
  ok('⑤ 取消本轮与 Ctrl+Enter 发送保留（含 IME 组合期判断）',
    srcOf['RunComposer.tsx'].includes('取消本轮') && srcOf['RunComposer.tsx'].includes('isComposing')
    && panel.includes('AbortController') && panel.includes('{ signal: ac.signal }'))
  ok('⑤ 线索 / 同伴 / 秘密 / 结局的既有能力保留',
    srcOf['RunCluePanel.tsx'].includes('先埋待寻') && srcOf['RunCluePanel.tsx'].includes('标为已获')
    && srcOf['RunCompanionPanel.tsx'].includes('知晓') && srcOf['RunCompanionPanel.tsx'].includes('可搭手')
    && srcOf['RunSecretEndingPanel.tsx'].includes('还差：') && srcOf['RunSecretEndingPanel.tsx'].includes('添加秘密')
    && srcOf['RunSecretEndingPanel.tsx'].includes('添加结局'))
  ok('⑤ 新建向导含场景起始三选一与角色卡挑选',
    srcOf['RunSetupDialog.tsx'].includes("'blank'") && srcOf['RunSetupDialog.tsx'].includes("'template'")
    && srcOf['RunSetupDialog.tsx'].includes("'script'") && srcOf['RunSetupDialog.tsx'].includes('listFreeChars')
    && srcOf['RunSetupDialog.tsx'].includes('listScripts') && srcOf['RunSetupDialog.tsx'].includes('SCENARIO_TEMPLATES'))
  ok('⑤ 世界引用与规则包入口保留', srcOf['RunSetupDialog.tsx'].includes('引用世界版本')
    && srcOf['RunSetupDialog.tsx'].includes('RULE_PACKS') && srcOf['RunOverviewBar.tsx'].includes('session.worldRef'))
  ok('⑤ 子组件统一经 onPersist 单次落库（不直连 db）',
    !/from '@\/lib\/db'/.test(allRun))
  ok('⑤ 切局中止在途一轮且旧局结果不回写当前界面（selIdRef 守卫）',
    panel.includes('selIdRef') && panel.includes('abortRef.current?.abort()')
    && panel.includes('selIdRef.current !== runId'))
  ok('⑤ 切局同时清空行动草稿（旧局未提交输入不带进新局）',
    /useEffect\(\(\) => \{[\s\S]*?abortRef\.current\?\.abort\(\)[\s\S]*?setActionText\(''\)[\s\S]*?\}, \[selId\]\)/.test(panel))
  ok('⑤ 本轮结算中禁止改工具箱 / 存档回滚（避免旧 session 覆盖刚改的内容）',
    panel.includes('本轮 KP 仍在结算') && panel.includes('aria-busy={busy}') && panel.includes('persistToolbox'))
  ok('⑤ 已删局不因异步回写复活且存档回滚按钮有视觉禁用态',
    panel.includes('deletedIdsRef') && srcOf['RunOverviewBar.tsx'].includes('busy?: boolean')
    && srcOf['RunOverviewBar.tsx'].includes('disabled={busy}'))
}

console.log(`\nrunPanelA11y: ${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
