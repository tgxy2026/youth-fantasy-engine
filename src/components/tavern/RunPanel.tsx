/**
 * 跑团互动（3.0 W4-3e · 4.0 Phase C 工作台重写）
 *
 * 「跑团」的界面：AI 当 **KP（守秘人）**主持一次有始有终的互动 ——
 * 玩家行动 → 系统掷检定 → KP 照结果演 → 落线索 / 揭秘密 / 判结局。
 *
 * 【4.0 工作台】三栏：左＝局列表（新建 / 重命名 / 删除）；中＝总览 + 行动输入 + KP 剧情记录与行动流水；
 * 右＝工具箱（场景 / 时钟 / 议程 / 线索 / 同伴 / 秘密·结局，均为独立组件，写入统一走 persist 单次落库）。
 * 新建一局改走向导（标题 / 规则包 / 世界引用 / 固定种子 / 场景起始三选一 / 角色卡挑玩家与同伴）。
 * 本文件仍持有页头、两栏空态盒、会话读写与检查点操作；数据与界面子组件位于 `./run/`。
 *
 * 🔴 遵守项目约定：弹窗用共享 `Modal`、按钮用 `Button`、禁 `window.prompt/confirm`（用 `confirmDialog`）、
 *    提示用 `showToast`；重命名走**行内编辑**；模型就绪判定只用 `useTavernReady`（含 ACP）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2, Trash2 } from 'lucide-react'
import * as db from '@/lib/db'
import {
  listRuns, getRun, saveRun, deleteRun, renameRun, newRun, addRunCheckpoint,
  dropRunCheckpoint, rollbackRunToCheckpoint, undoRunRollback,
  type RunSessionWithUndo,
} from '@/lib/run/store'
import { clueStats } from '@/lib/run/clues'
import { runKpTurn, type KpCheck } from '@/lib/run/turn'
import type { RunIndexItem, RunSession } from '@/lib/run/runTypes'
import type { WorldStoredRecord } from '@/lib/world/worldTypes'
import { Button } from '@/components/common/Button'
import { confirmDialog, copyText, showToast } from '@/components/dialogs/dialogs'
import HelpPopover from '@/components/common/HelpPopover'
import { PAGE_DESCRIPTION_CLASS, PAGE_HEADER_BLOCK_CLASS, PAGE_TITLE_CLASS } from '@/components/common/PageHeader'
import AIDataSourceNote from '@/components/ai/AIDataSourceNote'
import { useTavernReady } from '@/components/tavern/useTavernReady'
import RunOverviewBar from '@/components/tavern/run/RunOverviewBar'
import RunComposer from '@/components/tavern/run/RunComposer'
import RunMessageList from '@/components/tavern/run/RunMessageList'
import RunToolbox from '@/components/tavern/run/RunToolbox'
import RunSetupDialog, { type RunSetupPayload } from '@/components/tavern/run/RunSetupDialog'
import { errText, fmt } from '@/components/tavern/run/runUi'

export default function RunPanel() {
  const [list, setList] = useState<RunIndexItem[] | null>(null)
  const [selId, setSelId] = useState('')
  const [session, setSession] = useState<RunSessionWithUndo | null>(null)
  const [busy, setBusy] = useState(false)
  const [setupOpen, setSetupOpen] = useState(false)
  const [worlds, setWorlds] = useState<WorldStoredRecord[]>([])
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null)
  const [actionText, setActionText] = useState('')
  const [lastCheck, setLastCheck] = useState<KpCheck | null>(null)
  /** 当前在途一轮的取消器：切局/卸载/点「取消本轮」都中止，不把已取消的请求留成幽灵任务 */
  const abortRef = useRef<AbortController | null>(null)
  /** 当前选中的局 id（同步到 ref：异步回调据此判断自己是否还属于当前界面） */
  const selIdRef = useRef(selId)
  selIdRef.current = selId
  /** 已删除的局 id：防止切局/删除瞬间仍在途的旧局回调把它重新 saveRun 复活 */
  const deletedIdsRef = useRef<Set<string>>(new Set())
  useEffect(() => () => { abortRef.current?.abort() }, [])
  // 切局即中止在途的一轮：旧局结果不得回写到新选中的局界面上（会串局）
  // 同时清空行动草稿：旧局输入框里未提交的内容不得带进另一局（防误发串局）
  useEffect(() => {
    abortRef.current?.abort()
    setActionText('')
  }, [selId])
  /** 模型就绪判定：只用酒馆同源链（含 ACP），不用全局模型就绪钩子 */
  const tavernReady = useTavernReady(session?.model.providerId || undefined)
  const readyNote = tavernReady.ready
    ? ''
    : '模型尚未就绪：请先在酒馆控制面板配置可用模型，或在 ACP 模式下连接已有会话后再开始。'

  const load = useCallback(async () => {
    try {
      const items = await listRuns()
      setList(items)
      setSelId(prev => (prev && items.some(x => x.id === prev) ? prev : (items[0]?.id ?? '')))
      setWorlds(await db.listWorlds())
    } catch (e) { showToast('读取跑团互动列表失败：' + errText(e)) }
  }, [])

  useEffect(() => { void load() }, [load])

  // 选中局变化时载入详情
  useEffect(() => {
    let cancelled = false
    if (!selId) { setSession(null); return }
    void (async () => {
      try {
        const s = await getRun(selId)
        if (!cancelled) { setSession(s as RunSessionWithUndo | null); setLastCheck(null) }
      } catch (e) { if (!cancelled) showToast('载入这一局失败：' + errText(e)) }
    })()
    return () => { cancelled = true }
  }, [selId])

  const persist = useCallback(async (next: RunSessionWithUndo) => {
    const saved = await saveRun(next) as RunSessionWithUndo
    setSession({ ...next, updatedAt: saved.updatedAt })
    setList(await listRuns())
    return saved
  }, [])

  const doCreate = useCallback(async (payload: RunSetupPayload) => {
    setBusy(true)
    try {
      const s: RunSession = newRun(payload.title, { providerId: '' })
      if (payload.worldRef) s.worldRef = payload.worldRef
      if (payload.rulePack) s.rulePack = payload.rulePack
      if (payload.scenario) s.scenario = payload.scenario
      if (typeof payload.seed === 'number') s.seed = payload.seed
      if (payload.scriptId) s.scriptId = payload.scriptId
      if (payload.playerCharId) s.playerCharId = payload.playerCharId
      if (payload.companions.length) s.companions = payload.companions
      const saved = await saveRun(s)
      setSetupOpen(false)
      await load()
      setSelId(saved.id)
      showToast('已新建一局')
    } catch (e) { showToast('新建失败：' + errText(e)) } finally { setBusy(false) }
  }, [load])

  const doDelete = useCallback(async (id: string, title: string) => {
    if (busy && selId === id) {
      showToast('本轮 KP 仍在结算，请先取消或等结束后再删除', 'info')
      return
    }
    const okd = await confirmDialog({ title: '删除这一局？', message: `「${title}」连同它的线索、同伴、存档都会被删除，不可恢复。`, danger: true, confirmText: '删除' })
    if (!okd) return
    try {
      await deleteRun(id)
      deletedIdsRef.current.add(id)
      if (selId === id) setSelId('')
      await load()
      showToast('已删除')
    } catch (e) { showToast('删除失败：' + errText(e)) }
  }, [busy, selId, load])

  const doAction = useCallback(async () => {
    if (!session || !actionText.trim() || busy) return
    if (!tavernReady.ready) { showToast(readyNote || '模型尚未就绪'); return }
    const runId = session.id
    const ac = new AbortController()
    abortRef.current = ac
    setBusy(true)
    try {
      const r = await runKpTurn(session, actionText.trim(), { signal: ac.signal })
      if (selIdRef.current !== runId) {
        if (deletedIdsRef.current.has(runId)) return
        // 途中切到了别的局：结果只回写原局（带已掷检定），绝不覆盖当前选中的会话界面
        try { await saveRun(r.session as RunSessionWithUndo); await load() } catch (e) { showToast('原局结果回写失败：' + errText(e)) }
        return
      }
      setLastCheck(r.check)
      setActionText('')
      await persist(r.session as RunSessionWithUndo)
      if (r.cancelled) showToast('已取消')
    } catch (e) {
      if (selIdRef.current === runId) showToast('这一轮没跑通：' + errText(e))
    } finally {
      if (abortRef.current === ac) abortRef.current = null
      setBusy(false)
    }
  }, [session, actionText, busy, persist, tavernReady.ready, readyNote, load])

  const doCheckpoint = useCallback(async () => {
    if (!session) return
    if (busy) { showToast('本轮 KP 仍在结算，请稍后再存档', 'info'); return }
    try { await persist(addRunCheckpoint(session, `第 ${(session.checkpoints ?? []).length + 1} 档`)); showToast('已存档') }
    catch (e) { showToast('存档失败：' + errText(e)) }
  }, [session, persist, busy])

  const doRollback = useCallback(async (cpId: string) => {
    if (!session) return
    if (busy) { showToast('本轮 KP 仍在结算，请稍后再回滚', 'info'); return }
    const okd = await confirmDialog({ title: '回到这个存档？', message: '当前进度会先留一份，之后可用「撤销回滚」找回。', confirmText: '回滚' })
    if (!okd) return
    const next = rollbackRunToCheckpoint(session, cpId)
    if (!next) { showToast('存档不存在'); return }
    try { await persist(next); showToast('已回到该存档') }
    catch (e) { showToast('回滚失败：' + errText(e)) }
  }, [session, persist, busy])

  const doDropCheckpoint = useCallback(async (cpId: string) => {
    if (!session) return
    if (busy) { showToast('本轮 KP 仍在结算，请稍后再删存档', 'info'); return }
    try { await persist(dropRunCheckpoint(session, cpId)) }
    catch (e) { showToast('删除存档失败：' + errText(e)) }
  }, [session, persist, busy])

  const doUndo = useCallback(async () => {
    if (!session) return
    if (busy) { showToast('本轮 KP 仍在结算，请稍后再撤销回滚', 'info'); return }
    try { await persist(undoRunRollback(session)); showToast('已撤销上次回滚') }
    catch (e) { showToast('撤销失败：' + errText(e)) }
  }, [session, persist, busy])

  const doCopyReport = useCallback(() => {
    if (!session) return
    const clocks = session.clocks ?? []
    const agendas = session.agendas ?? []
    const lines = [
      `# 跑团战报：${session.title}`,
      session.worldRef ? `- 引用世界：${session.worldRef.worldName ?? '世界'} v${session.worldRef.version}` : '',
      session.scenario ? `- 场景卡：${session.scenario.title}` : '',
      `- 线索：${session.clues.filter(c => c.acquired).length}/${session.clues.length}`,
      `- 秘密：${session.secrets.filter(s => s.unlocked).length}/${session.secrets.length}`,
      '',
      '## 行动流水',
      ...(session.actions.length
        ? session.actions.map((a, idx) => `${idx + 1}. [${a.kind}] ${a.text}${typeof a.roll === 'number' ? `（掷 ${a.roll}/${a.difficulty} ⇒ ${a.outcome}）` : ''}${a.consequence ? `\n   ↳ ${a.consequence}` : ''}`)
        : ['（暂无行动）']),
      ...(clocks.length
        ? ['', '## 进度时钟', ...clocks.map(c => `- ${c.name}：${c.filled}/${c.segments}${c.filled >= c.segments ? '（已满）' : ''}`)]
        : []),
      ...(agendas.length
        ? ['', '## NPC / 势力议程', ...agendas.map(a => `- ${a.actor} → ${a.goal}（${a.progress}/10${a.done ? '，已完成' : ''}）`)]
        : []),
    ].filter(Boolean)
    void copyText(lines.join('\n'), '已复制跑团战报')
  }, [session])

  /** 工具箱写入：结算期间拒绝（否则 KP 结果会基于旧 session 覆盖掉刚才的编辑） */
  const persistToolbox = useCallback(async (next: RunSessionWithUndo) => {
    if (busy) throw new Error('本轮 KP 仍在结算，完成后再编辑工具箱')
    await persist(next)
  }, [busy, persist])

  const stats = session ? clueStats(session) : { acquired: 0, total: 0 }

  return (
    <div data-adaptive-conversation className="page-enter flex h-full flex-col overflow-hidden">
<header data-guide="page-header" className={`${PAGE_HEADER_BLOCK_CLASS} mb-3`}>
        <div className="flex flex-wrap items-center gap-2">
        <h1 className={`${PAGE_TITLE_CLASS} mr-1`}>跑团互动</h1>
        <HelpPopover title="跑团互动怎么用" width="26rem" size={14}>
          AI 在这里当 <b>KP（守秘人）</b>主持一次有始有终的冒险 —— 不是陪聊，而是裁决与推进。
          {'\n\n'}· 在下方「你的行动」里写你要做什么（观察 / 交谈 / 取证…），也可以只写「我想撬开抽屉」。
          {'\n\n'}· 🔴 成败由系统掷定：系统先按行动难度掷一次检定，把「大成功 / 成功 / 擦边 / 失败」写进提示词，
          KP 必须照这个结果演 —— 失败不会写成成功，擦边一定带代价。这样同一句话的结果才可复现。
          {'\n\n'}· 右侧「工具箱」按页签放场景卡、进度时钟、NPC 议程、线索、同伴、秘密与结局；
          时钟与议程每轮最多推进 ±1 格，满格只提示、不自动改结局。
          {'\n\n'}· 每局可以「存档」：打一档、随时回滚（回滚本身也能撤销）。
          <AIDataSourceNote feature="tavern-run" />
        </HelpPopover>

        <div className="ml-auto flex items-center gap-2">
          <Button variant="primary" size="md" disabled={busy} onClick={() => setSetupOpen(true)}>＋ 新建一局</Button>
        </div>
        </div>
        <p className={PAGE_DESCRIPTION_CLASS}>AI 当 KP：检定、线索、同伴与结局，存档可回滚。</p>
      </header>

      <div data-conversation-layout className="flex flex-1 min-h-0 gap-3 pt-3">
        {/* 左：局列表 */}
        <aside data-guide="run-sessions" className="w-72 shrink-0 space-y-1.5 overflow-y-auto">
          {list === null ? (
            <div className="flex items-center gap-2 py-6 text-ink-400"><Loader2 size={15} className="animate-spin text-amber" /><span className="text-13">读取中…</span></div>
          ) : list.length === 0 ? (
            // 空态盒撑满栏高 + 居中（OPT-009）：与右栏空态盒逐字同款，父级 flex stretch 保证等高。
            // ⚠️ 这里是三目括号表达式，注释必须用行注释，不能用 JSX 注释。
            <div className="rounded-lg border border-ink-700 bg-ink-850/30 p-4 text-12 leading-relaxed text-ink-400 h-full flex items-center justify-center text-center">
              <p>还没有跑团互动。<b className="text-ink-200">「＋ 新建一局」</b>开始 —— 之后在右侧输入你的行动就能开跑。</p>
            </div>
          ) : list.map(it => (
            <div key={it.id}
              className={`rounded-lg border px-3 py-2 cursor-pointer transition-colors ${selId === it.id ? 'border-amber/50 bg-ink-800/60' : 'border-ink-700 bg-ink-850/30 hover:bg-ink-800/40'}`}
              onClick={() => setSelId(it.id)}>
              {renaming?.id === it.id ? (
                <input autoFocus
                  className="w-full h-7 bg-ink-900 border border-amber/50 rounded px-2 text-13 text-ink-100 outline-none"
                  value={renaming.text}
                  onChange={e => setRenaming({ id: it.id, text: e.target.value })}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
                      const nextTitle = renaming.text.trim()
                      void renameRun(it.id, renaming.text).then(() => {
                        if (nextTitle && it.id === selId) setSession(s => (s && s.id === it.id ? { ...s, title: nextTitle } : s))
                        return load()
                      }).catch(err => showToast('重命名失败：' + (err instanceof Error ? err.message : String(err)), 'error'))
                      setRenaming(null)
                    }
                    if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) setRenaming(null)
                  }}
                  onBlur={() => {
                    const nextTitle = renaming.text.trim()
                    void renameRun(it.id, renaming.text).then(() => {
                      if (nextTitle && it.id === selId) setSession(s => (s && s.id === it.id ? { ...s, title: nextTitle } : s))
                      return load()
                    }).catch(err => showToast('重命名失败：' + (err instanceof Error ? err.message : String(err)), 'error'))
                    setRenaming(null)
                  }}
                  onClick={e => e.stopPropagation()} />
              ) : (
                <div className="flex items-center gap-1.5">
                  <span className="flex-1 truncate text-13 text-ink-100">{it.title}</span>
                  <Button variant="icon-muted" size="sm" title="重命名"
                    onClick={e => { e.stopPropagation(); setRenaming({ id: it.id, text: it.title }) }}>✎</Button>
                  <Button variant="icon-danger" size="sm" title={busy && selId === it.id ? '本轮 KP 仍在结算，请稍后再删除' : '删除'}
                    disabled={busy && selId === it.id}
                    onClick={e => { e.stopPropagation(); void doDelete(it.id, it.title) }}><Trash2 size={13} /></Button>
                </div>
              )}
              <div className="mt-1 text-10 text-ink-500 truncate">
                {it.companionBrief ? `同伴：${it.companionBrief} · ` : ''}线索 {it.clueCount}
                {it.reachedEnding ? ` · 结局「${it.reachedEnding}」` : ''}
              </div>
              <div className="text-10 text-ink-600 truncate">{it.worldBrief ? `世界 ${it.worldBrief} · ` : ''}{fmt(it.updatedAt)}</div>
            </div>
          ))}
        </aside>

        {/* 右：局详情 */}
        <section className="flex-1 min-w-0 overflow-y-auto pr-1">
          {!session ? (
            // 与左栏空态盒同款（OPT-009）：等高 + 居中，详见左栏注释
            <div className="rounded-lg border border-ink-700 bg-ink-850/30 p-4 text-12 leading-relaxed text-ink-400 h-full flex items-center justify-center text-center">
              在列表中选一局，或新建一局。跑团互动的每一步都记在「行动流水」里，可存档、可回滚。
            </div>
          ) : (
            <div className="flex flex-col gap-3 xl:flex-row xl:items-start">
              {/* 中栏：总览 + 行动输入 + KP 剧情记录 / 行动流水 */}
              <div className="flex-1 min-w-0 space-y-3">
                <RunOverviewBar
                  session={session}
                  stats={stats}
                  busy={busy}
                  onCopyReport={doCopyReport}
                  onCheckpoint={() => void doCheckpoint()}
                  onRollback={cpId => void doRollback(cpId)}
                  onDropCheckpoint={cpId => void doDropCheckpoint(cpId)}
                  onUndoRollback={() => void doUndo()}
                />

                <div data-guide="run-action" className="rounded-lg border border-ink-700 bg-ink-850/30 p-3">
                  <RunComposer
                    actionText={actionText}
                    onChange={setActionText}
                    busy={busy}
                    lastCheck={lastCheck}
                    rulePackId={session.rulePack}
                    ready={tavernReady.ready}
                    readyNote={readyNote}
                    onSend={() => void doAction()}
                    onCancel={() => abortRef.current?.abort()}
                  />
                </div>

                <RunMessageList messages={session.messages} actions={session.actions} />
              </div>

              {/* 右栏：工具箱（窄屏自动堆到下方） */}
              <div data-guide="run-clues" aria-busy={busy} inert={busy}
                className={`xl:w-[22rem] shrink-0 ${busy ? 'opacity-60 pointer-events-none' : ''}`}>
                <RunToolbox session={session} onPersist={persistToolbox} />
              </div>
            </div>
          )}
        </section>
      </div>

      <RunSetupDialog
        open={setupOpen}
        busy={busy}
        worlds={worlds}
        onCreate={doCreate}
        onClose={() => { if (!busy) setSetupOpen(false) }}
      />
    </div>
  )
}
