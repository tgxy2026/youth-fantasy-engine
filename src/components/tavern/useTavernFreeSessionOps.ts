// ============ 自由对话 · 会话级操作（改名 / 删除 / 消息 / 导演指令）============
//
// 3.8.4 · 第 15 批 C5/F5：自 `useTavernFreeModel.tsx` 抽出（只搬不改）。
import { useState, type Dispatch, type SetStateAction } from 'react'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import * as store from '@/lib/tavern/store'
import type { FreeSession, TavernDirectorNote } from '@/lib/tavern/types'

export function useTavernFreeSessionOps({
  session, setSession, commit, refreshSessions, clearSessionContext,
}: {
  session: FreeSession | null
  setSession: Dispatch<SetStateAction<FreeSession | null>>
  commit: (next: FreeSession) => Promise<void>
  refreshSessions: () => Promise<void>
  clearSessionContext: () => void
}) {
  /** 会话名内联编辑：列表里只显示标题，改不了就只能删了重开，所以给个直接改的入口 */
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')

  /** 提交会话改名（Enter / 失焦保存，Esc 取消）。与原名相同则不写库、不提示。 */
  const saveTitle = async () => {
    const cur = session
    setEditingTitle(false)
    if (!cur) return
    const nextTitle = titleDraft.trim()
    if (!nextTitle || nextTitle === cur.title) return
    const updated: FreeSession = { ...cur, title: nextTitle, updatedAt: Date.now() }
    try {
      await store.saveFreeSession(updated) // store 会一并更新索引里的标题
      setSession(s => (s && s.id === updated.id ? updated : s))
      refreshSessions()
      showToast('已改名')
    } catch (e) {
      showToast(`改名失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    }
  }

  const saveEdited = (id: string, text: string) => {
    if (!session) return
    void commit(store.patchMessage(session, id, { content: text, edited: true }))
  }

  const toggleHidden = (id: string) => {
    if (!session) return
    const next = store.toggleMessageHidden(session, id)
    void commit(next)
    const m = next.messages.find(x => x.id === id)
    showToast(m?.hidden ? '已隐藏：这条不再进上下文，界面仍留着' : '已恢复：这条重新参与上下文', 'info')
  }

  const removeMsg = async (id: string) => {
    if (!session) return
    const okGo = await confirmDialog({
      title: '删掉这一条？',
      message: '删除后不再参与上下文，也不再显示。\n这一步不可撤销（记忆是角色级的，已经整理进去的内容不受影响）。',
      confirmText: '删除',
      danger: true,
    })
    if (!okGo) return
    void commit(store.dropMessage(session, id))
  }

  /** 临时导演指令（B2）：与剧情推演同一套；落库即生效，传 null 即清除 */
  const applyDirectorNote = async (note: TavernDirectorNote | null) => {
    if (!session) return
    const prev = session
    const next = store.setDirectorNote(session, note)
    setSession(next)
    try {
      await store.saveFreeSession(next)
    } catch (e) {
      setSession(cur => (cur && cur.id === prev.id ? prev : cur))
      showToast('保存导演指令失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    }
  }

  const removeSession = async () => {
    if (!session) return
    const okGo = await confirmDialog({
      title: '删除这个会话？',
      message: '对话记录会一并删除。\n注意：Ta的记忆是按角色存的，所以记忆不会跟着消失。',
      confirmText: '删除',
      danger: true,
    })
    if (!okGo) return
    try {
      await store.deleteFreeSession(session.id)
      setSession(null)
      clearSessionContext()
      await refreshSessions()
      showToast('已删除会话')
    } catch (e) {
      showToast('删除会话失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    }
  }

  /** 在场调度（A6）：改的是这一场，落库即生效（下一轮组装就用新值） */
  const applyDirection = async (next: FreeSession) => {
    try {
      await store.saveFreeSession(next)
      setSession(cur => (cur && cur.id === next.id ? next : cur))
    } catch (e) {
      showToast('保存在场调度失败：' + (e instanceof Error ? e.message : String(e)), 'error')
    }
  }

  return {
    editingTitle, setEditingTitle, titleDraft, setTitleDraft,
    saveTitle, saveEdited, toggleHidden, removeMsg, applyDirectorNote, removeSession, applyDirection,
  }
}
