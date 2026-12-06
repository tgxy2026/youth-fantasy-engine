/**
 * 自由对话 · 右栏状态（3.8.4 · C5/F5 从 TavernFree 拆出）。
 *
 * 三个分段：角色状态（只读）/ 本场数值（可改）/ 检查点。
 * ⚠️ 整块**不用 `castCards.length > 0` 门控** —— 卡被删或还没加载完时，
 *    右栏会连「本场数值」一起消失（这正是反馈里「勾了启用却不显示」的一部分）。
 */
import { Button } from '@/components/common/Button'
import Avatar from '@/components/common/Avatar'
import TavernStatusBar from '@/components/tavern/TavernStatusBar'
import TavernVarsPanel from '@/components/tavern/TavernVarsPanel'
import { scriptSceneLine } from '@/lib/tavern/script'
import type { VarKey } from '@/lib/tavern/types'
import { primaryAiCharId } from '@/components/tavern/useTavernFreeModel'
import { charVarsToTavern, type TavernFreeModel } from '@/components/tavern/TavernFreeShared'

export default function TavernFreeSidePanel({ model }: { model: TavernFreeModel }) {
  const {
    session, aiCards, castCards, charCard, statusModel, statusTab, setStatusTab,
    statusCharId, setStatusCharId, varsCharId, setVarsCharId, varKeys, setVar,
    setPrimaryNote, setOtherVar, setOtherNote, resetOtherVars, resetVars,
    saveCheckpoint, rollbackToCp, undoRollbackCp, dropCp,
  } = model

  if (!session) return null

  return (
    <aside data-guide="free-status" className="w-72 shrink-0 flex flex-col rounded-lg border border-ink-700 bg-ink-850/40 min-h-0">
      {/* 分段切换。红线：分段用 toggle + selected，不要静止无框的 ghost */}
      <div className="flex gap-1 border-b border-ink-700 p-2">
        <Button
          variant="toggle" size="sm" className="flex-1 justify-center"
          selected={statusTab === 'status'} onClick={() => setStatusTab('status')}
          title="这一场的场景、在场角色的关系状态与记忆计数（只读）"
        >
          角色状态
        </Button>
        <Button
          variant="toggle" size="sm" className="flex-1 justify-center"
          selected={statusTab === 'vars'} onClick={() => setStatusTab('vars')}
          title="这一场的好感 / 信任 / 精神 / 心情 / 地点（改完回车生效）"
        >
          本场状态
        </Button>
        <Button
          variant="toggle" size="sm" className="flex-1 justify-center"
          selected={statusTab === 'cp'} onClick={() => setStatusTab('cp')}
          title="在这一场存一个检查点，之后一键回到那一刻（消息 + 角色记忆 + 本场数值一起还原）"
        >
          检查点
        </Button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {statusTab === 'cp' ? (
          <>
            <div>
              <div className="flex items-center justify-between">
                <span className="text-11 text-ink-500">检查点（{(session.checkpoints ?? []).length}）</span>
                <Button variant="secondary" size="xs" onClick={() => saveCheckpoint()}>＋ 存一个</Button>
              </div>
              {(session.checkpoints ?? []).length === 0 ? (
                <p className="mt-1 text-10 leading-relaxed text-ink-600">
                  还没有检查点。存一个之后，后面无论聊成什么样都能回到那一刻 ——
                  消息、「在场角色的记忆」与本场数值一起还原，而且可以撤销。
                </p>
              ) : (
                <ul className="mt-1 space-y-1">
                  {[...(session.checkpoints ?? [])].sort((a, b) => b.at - a.at).map(cp => (
                    <li key={cp.id} className="flex items-center gap-1.5">
                      <span
                        className="min-w-0 flex-1 truncate text-11 text-ink-300"
                        title={`第 ${cp.messageCount} 条 · ${cp.memories.length} 位角色的记忆 · ${new Date(cp.at).toLocaleString()}`}
                      >
                        {cp.label || `第 ${cp.messageCount} 条`}
                      </span>
                      <Button variant="secondary" size="xs" className="shrink-0"
                        onClick={() => void rollbackToCp(cp.id)}>
                        回到这里
                      </Button>
                      <Button variant="danger" size="xs" className="shrink-0"
                        title="删掉这个检查点（不影响对话）"
                        onClick={() => dropCp(cp.id)}>
                        ×
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              {session.undoSnapshot && (
                <Button variant="secondary" size="xs" className="mt-1.5 w-full"
                  onClick={() => void undoRollbackCp()}>
                  ↩ 撤销上次回滚（{new Date(session.undoSnapshot.at).toLocaleTimeString()}）
                </Button>
              )}
            </div>
            {/* 🔴 自由模式的记忆是**角色级、跨会话共享**的 —— 回滚会动到别处，必须写在看得见的地方 */}
            <p className="border-t border-ink-700 pt-2 text-10 leading-relaxed text-ink-600">
              与剧情推演不同：这里的记忆按角色存、跨会话共享 ——
              所以回滚会把这位角色在别的对话里记得的事一起退回去。
              只想丢消息、不动记忆的话，用「重说」或删单条。
            </p>
          </>
        ) : statusTab === 'status' ? (
          <>
            <TavernStatusBar
              model={statusModel}
              sceneText={
                [session.scene?.place, session.scene?.time].filter(Boolean).join(' · ')
                // 没手填场景时用剧本的名字与情境顶上（这一场本来就有处境，不该显示"未设定"）
                || scriptSceneLine(session.script)
              }
            />

            {/* 在场的人：只列 AI 扮演的（用户演的那位不是观察对象）。
                点一个 = 把「Ta这几天的生活 / 心情」切到这位名下。
                只在多角色时出现 —— 单角色只有一个人可看，列出来纯属占地方。 */}
            {aiCards.length > 1 && (
              <div className="border-t border-ink-700 pt-2">
                <div className="text-10 text-ink-500 mb-1">
                  AI 扮演<span className="text-ink-600">（点名字看他这几天的生活）</span>
                </div>
                <ul className="space-y-1">
                  {aiCards.map(c => {
                    const on = c.id === statusCharId
                    return (
                      <li key={c.id}>
                        <button
                          type="button"
                          onClick={() => setStatusCharId(c.id)}
                          title={`看 ${c.name || 'Ta'} 这几天的生活`}
                          className={`w-full flex items-center gap-1.5 rounded-md border px-1.5 py-1 text-left transition-colors ${
                            on ? 'border-amber/40 bg-amber/15' : 'border-transparent hover:bg-ink-800/60'
                          }`}
                        >
                          <Avatar src={c.avatar} name={c.name} size={18} />
                          <span className={`truncate text-11 ${on ? 'text-amber' : 'text-ink-200'}`}>
                            {c.name || '（未命名）'}
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </div>
            )}
          </>
        ) : (
          /* 本场数值：**全项目唯一的显示与修改入口**（2026-09-16 去重 ——
             原先中间那条状态栏里还有一份只读/可改的副本，已删）。
             反馈 #4：多角色同场时，这里看的是「当前选中的那位」角色卡上的持久数值；
             主角色（AI 扮演的第一个角色，见 primaryAiCharId）走会话工作副本并每轮回写卡，其余角色直接读写各自的卡。 */
          <div className="space-y-2">
            {aiCards.length > 1 && (
              <div>
                <div className="text-10 text-ink-500 mb-1">看哪位角色的数值</div>
                <ul className="space-y-1">
                  {aiCards.map(c => {
                    const on = (varsCharId || primaryAiCharId(session)) === c.id
                    return (
                      <li key={c.id}>
                        <button
                          type="button"
                          onClick={() => setVarsCharId(c.id)}
                          title={`看 ${c.name || 'Ta'} 的本卡数值`}
                          className={`w-full flex items-center gap-1.5 rounded-md border px-1.5 py-1 text-left transition-colors ${
                            on ? 'border-amber/40 bg-amber/15' : 'border-transparent hover:bg-ink-800/60'
                          }`}
                        >
                          <Avatar src={c.avatar} name={c.name} size={18} />
                          <span className={`truncate text-11 ${on ? 'text-amber' : 'text-ink-200'}`}>
                            {c.name || '（未命名）'}
                          </span>
                          {c.id === primaryAiCharId(session) && <span className="ml-auto text-10 text-ink-500">主</span>}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </div>
            )}
            {(() => {
              const activeId = varsCharId || primaryAiCharId(session) || ''
              const primary = activeId === primaryAiCharId(session)
              const card = castCards.find(c => c.id === activeId) ?? null
              const vars = primary ? session?.vars : charVarsToTavern(card?.vars)
              const notes = (primary ? charCard?.vars?.notes : card?.vars?.notes) ?? {}
              const setV = (k: VarKey, raw: string) => (primary ? setVar(k, raw) : setOtherVar(activeId, k, raw))
              const setN = (k: VarKey, text: string) => (primary ? setPrimaryNote(k, text) : setOtherNote(activeId, k, text))
              const reset = primary ? () => void resetVars() : () => resetOtherVars(activeId)
              return (
                <TavernVarsPanel
                  vars={vars}
                  varKeys={varKeys}
                  onSetVar={setV}
                  onSetNote={setN}
                  noteOf={k => notes[k] ?? ''}
                  onResetVars={reset}
                  readOnly={!!session?.endedAt}
                  // 🔴 W2-4c（§13 F2）：把当前卡的「进度锁」原文交给面板做一致性提示（只读，面板不改卡）
                  paceLock={card?.conduct?.paceLock ?? ''}
                />
              )
            })()}
          </div>
        )}
      </div>

      <div className="p-2 border-t border-ink-700">
        <p className="text-10 text-ink-600 leading-relaxed">
          {statusTab === 'status'
            ? '角色状态只读 —— 来自六栏记忆，整理入口是「结束本轮对话」；要直接改就去「角色卡片」页的记忆区。'
            : '数值每轮回复后自动结算，也可随时手改；聊天过程中不跑整理，所以不会卡住对话。'}
        </p>
      </div>
    </aside>
  )
}
