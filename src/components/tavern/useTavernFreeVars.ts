// ============ 自由对话 · 本场数值操作 ============
//
// 3.8.4 · 第 15 批 C5/F5：自 `useTavernFreeModel.tsx` 抽出（只搬不改）。
// 🔴 所有写入仍走同一批纯函数与 commit 落库，手改来源标 manual。
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { primaryAiCharId } from '@/lib/tavern/primaryChar'
import type { CharVars } from '@/lib/tavern/varTypes'
import {
  varsOf, setVarManually, resetVarValues, recordVarChanges, turnSeqOf, setCharNote, emptyVars,
} from '@/lib/tavern/vars'
import type { FreeCharacter, FreeSession, VarKey } from '@/lib/tavern/types'

export function useTavernFreeVars({
  session, varKeys, charCard, castCards, commit, persistCharVars,
}: {
  session: FreeSession | null
  varKeys: VarKey[]
  charCard: FreeCharacter | null
  castCards: FreeCharacter[]
  commit: (next: FreeSession) => Promise<void>
  persistCharVars: (charId: string, cv: CharVars) => Promise<void> | void
}) {
  /**
   * 手改一个数值（主角色）。
   * 🔴 走 `setVarManually`（与模型增量同一个写入关口）→ 夹取、去重、变更记录只有一套规则；
   *    并标记来源 manual —— 重说时**不会**把作者刚改的数翻回去（那是作者的手，比模型准）。
   * 同时把新值回写主角色卡（反馈 #4：跨会话累积）。
   */
  const setVar = (key: VarKey, raw: string) => {
    if (!session) return
    const cur = varsOf(session, varKeys)
    const applied = setVarManually(cur.values, key, raw)
    if (applied.changes.length === 0) return
    const next = recordVarChanges({ ...cur, values: applied.values }, applied.changes, turnSeqOf(session.messages), 'manual')
    void commit({ ...session, vars: next })
    // 回写主角色卡：备注沿用卡上已有的（手改数值不动备注）
    const id = primaryAiCharId(session)
    if (id) void persistCharVars(id, { values: next.values ?? applied.values, notes: charCard?.vars?.notes ?? {} })
    showToast(`已改为 ${applied.changes.map(c => `${c.label} ${String(c.to || '空')}`).join('、')}`)
  }

  /** 改主角色某项的备注（作者手改入口）；空串＝清掉这条备注 */
  const setPrimaryNote = (key: VarKey, text: string) => {
    if (!charCard) return
    const cv = setCharNote(charCard.vars, key, text)
    void persistCharVars(charCard.id, cv)
  }

  /** 手改非主角色的数值（多角色同场，右栏切到某位时） */
  const setOtherVar = (charId: string, key: VarKey, raw: string) => {
    const card = castCards.find(c => c.id === charId)
    if (!card) return
    const cur = card.vars?.values ?? {}
    const applied = setVarManually(cur, key, raw)
    if (applied.changes.length === 0) return
    void persistCharVars(charId, { values: applied.values, notes: { ...(card.vars?.notes ?? {}) } })
    showToast(`已改为 ${applied.changes.map(c => `${c.label} ${String(c.to || '空')}`).join('、')}`)
  }

  /** 改非主角色某项的备注 */
  const setOtherNote = (charId: string, key: VarKey, text: string) => {
    const card = castCards.find(c => c.id === charId)
    if (!card) return
    void persistCharVars(charId, setCharNote(card.vars, key, text))
  }

  /** 把某位非主角色的本卡数值归零（多角色同场，右栏切到该角色时可用） */
  const resetOtherVars = (charId: string) => {
    void persistCharVars(charId, { values: emptyVars(varKeys).values, notes: {} })
    showToast('已将该角色本卡数值归零')
  }

  const resetVars = async () => {
    if (!session || varKeys.length === 0) return
    const cur = varsOf(session, varKeys)
    const applied = resetVarValues(cur.values, varKeys)
    if (applied.changes.length === 0) { showToast('数值已经在初始值上了', 'info'); return }
    const okGo = await confirmDialog({
      title: '重置本场数值？',
      message: `${applied.changes.map(c => c.label).join('、')} 会回到初始值（数值归 0，心情与地点清空）。\n这一场的变动记录会保留，但数值本身回不去 —— 要恢复得再手改一遍。\n（重置只清这一场的数值，角色卡上累积的状态也会一并归零。）`,
      confirmText: '重置',
      danger: true,
    })
    if (!okGo) return
    const next = recordVarChanges({ ...cur, values: applied.values }, applied.changes, turnSeqOf(session.messages), 'manual')
    void commit({ ...session, vars: next })
    // 角色卡上的持久状态一并归零
    const id = primaryAiCharId(session)
    if (id) void persistCharVars(id, { values: next.values ?? applied.values, notes: {} })
  }

  return { setVar, setPrimaryNote, setOtherVar, setOtherNote, resetOtherVars, resetVars }
}
