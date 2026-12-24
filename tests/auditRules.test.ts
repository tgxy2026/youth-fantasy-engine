// ============ 审计新硬线：尺寸缓存订阅 / 重复实现（2026-11-19）============
//
// 起因：两次"专项才发现的细节"——① 颉文姬面板把 zoom 缓存进 state 却不订阅变更，
// 改了界面缩放后仍按旧视口摆位；② stableHash 在两个模块各一份、逐字节相同，
// 台账里又存过这个值。这两类问题原来的 11 支扫描器都抓不到，所以沉淀成规则。
//
// 这里钉四件事：
//   ① 规则能抓到**历史缺陷的真实形态**（不是"理论上能抓"）；
//   ② 规则不会误伤**正确写法**（渲染期现读、effect 里读、有订阅的缓存）；
//   ③ 重复实现的判据是"逐字符相同 + 足够长"，不同实现/一句话小工具都不报；
//   ④ 豁免名单（PROVIDERS）登记的文件必须存在（否则名单变谎言）。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { PROVIDERS, scanStaleCache, scanStaleCacheSource, validateProviders } from '../scripts/audit/stale-cache.mjs'
import { MIN_BODY_CHARS, extractExportedFunctions, findDuplicateImpls, normalizeBody, scanDuplicateImpls } from '../scripts/audit/duplicate-impl.mjs'
import { scanRedlines, scanRedlinesSource } from '../scripts/audit/redline-checks.mjs'
import { reconcileHotCoverage, scanHotUncoveredFiles } from '../scripts/audit/coverage-checks.mjs'
import { scanProjectChecks } from '../scripts/audit/project-checks.mjs'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}
const read = (rel: string) => readFileSync(path.join(process.cwd(), rel), 'utf8')

/** 造一个"够长"的函数体（重复实现的长度门槛是 120 字符） */
const LONG_BODY = '{ const a = [1, 2, 3].map(n => n * 2); const b = a.filter(n => n > 2).join(","); const c = b.repeat(2); const d = c.split(",").length; return c + ":" + String(a.length) + "/" + String(d) }'

function main() {
  // ---------- ① 尺寸缓存订阅 ----------
  {
    // 真实形态：3.6.1 修复前的面板（useState 存 zoom，没有任何订阅）
    const bug = `export function usePanel() {
  const [zoom, setZoom] = useState(currentUiZoom)
  const [viewport, setViewport] = useState(viewportOf)
  return { zoom, viewport }
}`
    ok('🔴 抓到历史缺陷形态：缓存 zoom 但不订阅', scanStaleCacheSource('(fixture)/x.tsx', bug).length === 1)
    ok('命中带可定位的行号与规则名', (() => {
      const hit = scanStaleCacheSource('(fixture)/x.tsx', bug)[0]
      return hit?.rule === 'stale.cache' && hit.line === 2
    })(), JSON.stringify(scanStaleCacheSource('(fixture)/x.tsx', bug)))

    const withZoomEvent = bug.replace('  return { zoom, viewport }',
      "  useEffect(() => { window.addEventListener('yfe:zoom-changed', () => setZoom(currentUiZoom())) }, [])\n  return { zoom, viewport }")
    ok('有 yfe:zoom-changed 订阅 ⇒ 不报', scanStaleCacheSource('(fixture)/x.tsx', withZoomEvent).length === 0)

    const withResize = bug.replace('  return { zoom, viewport }',
      "  useEffect(() => { window.addEventListener('resize', () => setViewport(viewportOf())) }, [])\n  return { zoom, viewport }")
    ok('有 resize 订阅 ⇒ 不报', scanStaleCacheSource('(fixture)/x.tsx', withResize).length === 0)

    const withSharedSubscribe = bug.replace('  return { zoom, viewport }',
      '  useEffect(() => subscribeResize(() => setViewport(viewportOf())), [])\n  return { zoom, viewport }')
    ok('走共享 subscribeResize ⇒ 不报', scanStaleCacheSource('(fixture)/x.tsx', withSharedSubscribe).length === 0)

    ok('useState(() => window.innerWidth) 同样受管',
      scanStaleCacheSource('(fixture)/y.tsx', 'const [w] = useState(() => window.innerWidth)').length === 1)
    ok('🔴 渲染期现读不算缺陷（这是正确写法）',
      scanStaleCacheSource('(fixture)/z.tsx', 'const z = currentUiZoom()\nconst style = { width: foldPx(360, z) }').length === 0)
    ok('事件处理里读也不算缺陷',
      scanStaleCacheSource('(fixture)/z2.tsx', 'const onDown = () => { const z = currentUiZoom(); return z }').length === 0)
    ok('提供者文件豁免（theme.ts 是 zoom 的实现处）',
      scanStaleCacheSource('src/lib/settings/theme.ts', 'const [z] = useState(currentUiZoom)').length === 0)
    ok('注释里的写法不算（剥注释后判）',
      scanStaleCacheSource('(fixture)/w.tsx', '// const [z] = useState(currentUiZoom)\nconst x = 1').length === 0)
    ok('豁免名单里的文件确实存在', validateProviders(process.cwd()).ok, JSON.stringify(PROVIDERS))
  }

  // ---------- ② 重复实现 ----------
  {
    const same = `export function stableHash(text: string) ${LONG_BODY}`
    const dup = findDuplicateImpls([{ file: '(fixture)/a.ts', text: same }, { file: '(fixture)/b.ts', text: same }])
    ok('🔴 抓到历史缺陷形态：两份逐字节相同的实现', dup.length === 1, JSON.stringify(dup))
    ok('命中信息点名两个文件', dup[0]?.message.includes('(fixture)/b.ts'), dup[0]?.message)

    const different = `export function stableHash(text: string) ${LONG_BODY.replace('n * 2', 'n * 3')}`
    ok('实现不同（改了一个字）⇒ 不报',
      findDuplicateImpls([{ file: '(fixture)/a.ts', text: same }, { file: '(fixture)/b.ts', text: different }]).length === 0)

    ok('同一文件里的两份不算（跨文件才报）',
      findDuplicateImpls([{ file: '(fixture)/a.ts', text: same }]).length === 0)

    const trivial = 'export function emptyOf() { return "" }'
    ok('一句话小工具相同不算缺陷（滤掉巧合交集）',
      findDuplicateImpls([{ file: '(fixture)/a.ts', text: trivial }, { file: '(fixture)/b.ts', text: trivial }]).length === 0)

    ok('长度门槛是 120 字符（与实现常量一致）', MIN_BODY_CHARS === 120)
    ok('归一化会忽略排版差异',
      normalizeBody('{ const a = 1;\n  return a }') === normalizeBody('{const a=1;return a}'))

    // 括号/字符串配平：函数体里有对象字面量与带花括号的字符串模板
    const tricky = 'export function build() { const obj = { a: { b: 1 } }; const s = "}"; return obj.a.b + s.length }'
    const fns = extractExportedFunctions(tricky)
    ok('函数体能正确配平（对象字面量 + 字符串里的花括号）', fns.length === 1 && fns[0].body.endsWith('}'), JSON.stringify(fns[0]?.body?.slice(-20)))
  }

  // ---------- ③ 仓库现状：两条规则都应为 0 ----------
  {
    ok('当前仓库真的 0 处「尺寸缓存未订阅」', scanStaleCache(process.cwd()).findings.length === 0,
      JSON.stringify(scanStaleCache(process.cwd()).findings))
    ok('当前仓库真的 0 处「同名同体重复实现」', scanDuplicateImpls(process.cwd()).findings.length === 0,
      JSON.stringify(scanDuplicateImpls(process.cwd()).findings))
    const self = read('scripts/audit/self-check.mjs')
    ok('自检已接两条规则', self.includes('scanStaleCache(root') && self.includes('scanDuplicateImpls(root'))
    const runner = read('scripts/audit/run.mjs')
    ok('报告里能看见两条规则的结果', runner.includes('report.static.staleCache') && runner.includes('report.static.duplicateImpls'))
  }

  // ---------- ④ 第四轮硬线：红线 10–15 + 高风险零覆盖自动对账（2026-11-26） ----------
  {
    // 夹具路径用数组拼，避免 sourcePathGuard 将测试示例字符串误判为真实源码路径
    const fakeUi = ['src', 'components', 'x.tsx'].join('/')
    const fakeNewModal = ['src', 'components', 'wcp', 'NewSyncModal.tsx'].join('/')
    ok('🔴 抓到红线 10：裸 navigator.clipboard',
      scanRedlinesSource(fakeUi, 'navigator.clipboard.writeText(s)').some(x => x.rule === 'redline.clipboard'))
    ok('dialogs.tsx 真源豁免红线 10',
      scanRedlinesSource('src/components/dialogs/dialogs.tsx', 'navigator.clipboard.writeText(s)').length === 0)
    ok('🔴 抓到红线 11：未走 foldVh 的 vh/vw',
      scanRedlinesSource(fakeUi, '<div className="min-h-[55vh]" />').some(x => x.rule === 'redline.raw-vh'))
    ok('已走 foldVh 或 Modal maxHeight prop 不误报红线 11',
      scanRedlinesSource(fakeUi, '<Modal maxHeight="86vh" /><div style={{ minHeight: foldVh("55vh") }} />').length === 0)
    ok('🔴 抓到红线 12：SVG 表现属性 rgb(var(--x))',
      scanRedlinesSource(fakeUi, '<path fill="rgb(var(--amber))" />').some(x => x.rule === 'redline.svg-css-var'))
    ok('🔴 抓到红线 13：硬编码 z-index 魔数',
      scanRedlinesSource(fakeUi, '<div className="z-50" />').some(x => x.rule === 'redline.zindex-magic'))
    ok('🔴 抓到红线 14：文字按钮误用 variant="ghost"',
      scanRedlinesSource(fakeUi, '<Button variant="ghost" size="sm">提交</Button>').some(x => x.rule === 'redline.ghost-text'))
    ok('iconOnly 的 ghost 按钮不误报红线 14',
      scanRedlinesSource(fakeUi, '<Button variant="ghost" iconOnly><X /></Button>').length === 0)
    ok('🔴 抓到红线 15：Enter 未挡 isComposing',
      scanRedlinesSource(fakeUi, "if (e.key === 'Enter') submit()").some(x => x.rule === 'redline.ime-enter'))
    ok('带 isComposing 守卫不误报红线 15',
      scanRedlinesSource(fakeUi, "if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit()").length === 0)

    // 3.9.2 第五轮红线 16–18：border-ink-800 / 非白名单 dangerouslySetInnerHTML / data 层运行期 import
    ok('🔴 抓到红线 16：禁止 border-ink-800',
      scanRedlinesSource(fakeUi, '<div className="border border-ink-800" />').some(x => x.rule === 'redline.border-ink-800'))
    ok('border-ink-700 不误报红线 16',
      scanRedlinesSource(fakeUi, '<div className="border border-ink-700" />').length === 0)
    ok('🔴 抓到红线 17：全仓禁止 dangerouslySetInnerHTML（含 NovelEditor.tsx）',
      scanRedlinesSource(fakeUi, '<div dangerouslySetInnerHTML={{ __html: html }} />').some(x => x.rule === 'redline.dangerously-html')
      && scanRedlinesSource('src/components/editor/NovelEditor.tsx', '<div dangerouslySetInnerHTML={{ __html: html }} />').some(x => x.rule === 'redline.dangerously-html'))
    const fakeData = ['src', 'data', 'x.ts'].join('/')
    ok('🔴 抓到红线 18：src/data/** 非 type 运行期 import',
      scanRedlinesSource(fakeData, "import { helper } from '@/lib/helper'").some(x => x.rule === 'redline.data-runtime-import'))
    ok('src/data/** 纯 import type 豁免红线 18',
      scanRedlinesSource(fakeData, "import type { Helper } from '@/lib/helper'").length === 0)

    const covHit = reconcileHotCoverage(
      [{ file: 'src/components/wcp/WcpImportModal.tsx', lines: 100 }, { file: fakeNewModal, lines: 80 }],
      [{ file: 'src/components/wcp/WcpImportModal.tsx' }],
    )
    ok('🔴 高风险零覆盖对账能拦住未登记新文件',
      covHit.unregistered.length === 1 && covHit.unregistered[0].file === fakeNewModal)

    ok('当前仓库红线 10–21 全部为 0', scanRedlines(process.cwd()).findings.length === 0,
      JSON.stringify(scanRedlines(process.cwd()).findings))
    ok('🔴 抓到红线 19：hidden group-hover:flex 缺少 group-focus-within:flex',
      scanRedlinesSource(fakeUi, '<span className="hidden group-hover:flex" />').some(x => x.rule === 'redline.hover-only-actions'))
    ok('带 group-focus-within:flex 不误报红线 19',
      !scanRedlinesSource(fakeUi, '<span className="hidden group-hover:flex group-focus-within:flex" />').some(x => x.rule === 'redline.hover-only-actions'))
    ok('🔴 抓到红线 20：void copyText 后直接 setCopied',
      scanRedlinesSource(fakeUi, 'void copyText(x, "ok")\nsetCopied(x)').some(x => x.rule === 'redline.copy-unchecked'))
    ok('检查返回值后 setCopied 不误报红线 20',
      !scanRedlinesSource(fakeUi, 'const ok = await copyText(x, "ok")\nif (!ok) return\nsetCopied(x)').some(x => x.rule === 'redline.copy-unchecked'))
    ok('🔴 抓到红线 21：全局 keydown 缺 isComposing 守卫',
      scanRedlinesSource(fakeUi, "window.addEventListener('keydown', onKey)").some(x => x.rule === 'redline.global-keydown-ime'))
    ok('带 isComposing 守卫不误报红线 21',
      !scanRedlinesSource(fakeUi, "const onKey = (e) => { if (e.isComposing) return }\nwindow.addEventListener('keydown', onKey)").some(x => x.rule === 'redline.global-keydown-ime'))

    const policy = JSON.parse(read('scripts/audit/platform/policy.json')) as { editorAuditPaths?: string[] }
    ok('policy.json 已登记 3.9.2 editorAuditPaths（16 项）', Array.isArray(policy.editorAuditPaths) && policy.editorAuditPaths.length === 16)
    const ledger = JSON.parse(read('scripts/audit/coverage-ledger.json')) as { entries: { file: string }[] }
    const realHot = scanHotUncoveredFiles(process.cwd())
    const realRecon = reconcileHotCoverage(realHot.hotUncovered, ledger.entries)
    ok('当前仓库全部高风险零覆盖文件均已登记', realRecon.unregistered.length === 0,
      JSON.stringify(realRecon.unregistered))

    const self = read('scripts/audit/self-check.mjs')
    const runner = read('scripts/audit/run.mjs')
    ok('自检已接红线 10–21 与高风险零覆盖对账',
      self.includes('scanRedlines(root') && self.includes('reconcileHotCoverage('))
    ok('报告里能看见红线 10–21 结果', runner.includes('report.static.redlines'))

    // 4.0.3 第六轮 + 4.0.5 第七轮：云同步安全 / 层级编号 / CM6 / IME / 浮层 / Electron 宿主 / 同源导入硬线
    const badProject = scanProjectChecks(process.cwd(), {
      read: (rel) => {
        if (rel === 'shared/storeSchema.json') return JSON.stringify({ stores: [{ name: 'snapshots', tier: 'cold-cas', external: { desktop: true }, syncPolicy: 'sync' }] })
        if (rel === 'electron/remoteSync.cjs') return 'async function req(){ clearTimeout(timer); await reader.read() }\nasync function webdavRequest(){ setTrustSelfSigned(true) }\nasync function s3Request(){}'
        if (rel === 'electron/syncIpc.cjs') return 'const tmp = safe + ".tmp"; fsp.rename(safe, safe + ".bak")'
        if (rel === 'electron/secretVault.cjs') return 'const tmp = `${file}.tmp`'
        if (rel === 'electron/agentIpc.cjs') return 'return { invalidateEnginePage }'
        if (rel === 'electron/main.cjs') return 'void startModeService()'
        if (rel === 'electron/dataPathIpc.cjs') return 'try { await fsp.access(p) } catch {}'
        if (rel === 'electron/storeIpc.cjs') return 'store.integrityCheck(JSON.parse(r.text))'
        if (rel === 'src/lib/sync/syncMerge.ts') return 'if (b === undefined && bHash === undefined) {}'
        if (rel === 'src/components/editor/CodeMirrorProseEditor.tsx') return 'EditorView.domEventHandlers({ keydown(event) {} })'
        if (rel === 'src/components/editor/useNovelEditorGhost.ts') return "if (e.key === 'Escape' && ghost) {}\nif (isComposing) return"
        if (rel === 'src/lib/app/overlayScope.ts') return 'function syncBackground() {}'
        if (rel === 'src/components/app/ProjectHub.tsx') return 'importProject()'
        if (rel === 'src/components/app/BackupManager.tsx') return 'importProject()'
        if (rel === 'src/lib/sync/projectAsCopy.ts') return 'export function planAsCopy() {}'
        return 'nextAutoCode("geo", rows)'
      },
    })
    ok('🔴 第六轮硬线能拦住 cold-cas 误设 sync', badProject.findings.some(f => f.rule === 'sync.cold-cas-local-only'))
    ok('🔴 第六轮硬线能拦住 remoteSync 缺 no-store', badProject.findings.some(f => f.rule === 'sync.remote-no-cache'))
    ok('🔴 第六轮硬线能拦住 .bak 回流同步目录与子目录无守卫',
      badProject.findings.some(f => f.rule === 'sync.bak-outside-dir')
      && badProject.findings.some(f => f.rule === 'sync.subfile-traversal'))
    ok('🔴 第六轮硬线能拦住 bHash 缺空库守卫', badProject.findings.some(f => f.rule === 'sync.base-hash-empty-guard'))
    ok('🔴 第六轮硬线能拦住裸调 nextAutoCode', badProject.findings.some(f => f.rule === 'autocode.shared-helper'))
    ok('🔴 第七轮硬线能拦住 CM6 缺 Prec.highest 与撤销栈隔离',
      badProject.findings.some(f => f.rule === 'cm6.keydown-prec-highest')
      && badProject.findings.some(f => f.rule === 'cm6.sync-no-history'))
    ok('🔴 第七轮硬线能拦住伴写 IME 守卫顺序错误与 toast 被 inert',
      badProject.findings.some(f => f.rule === 'editor.ghost-ime-first')
      && badProject.findings.some(f => f.rule === 'overlay.toast-not-inert'))
    ok('🔴 第七轮硬线能拦住 Electron 五类宿主缺陷',
      badProject.findings.some(f => f.rule === 'electron.agent-mode-exported')
      && badProject.findings.some(f => f.rule === 'electron.datapath-access-isolated')
      && badProject.findings.some(f => f.rule === 'electron.store-load-json-guarded')
      && badProject.findings.some(f => f.rule === 'electron.remote-sync-timeout-covers-body')
      && badProject.findings.some(f => f.rule === 'electron.unique-tmp-files'))
    ok('🔴 第七轮硬线能拦住同源导入接线缺失', badProject.findings.some(f => f.rule === 'lineage.import-wiring'))
    const realProject = scanProjectChecks(process.cwd())
    ok('当前仓库 4.0.3/4.0.5 专项硬线全部为 0', realProject.findings.length === 0, JSON.stringify(realProject.findings))
  }

  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} auditRules ${pass}/${pass + fail}`)
  if (fail) process.exitCode = 1
}

main()
