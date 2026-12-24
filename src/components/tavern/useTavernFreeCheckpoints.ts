// ============ 自由对话 · 检查点 / 回滚 ============
//
// 3.8.4 · 第 15 批 C5/F5：自 `useTavernFreeModel.tsx` 抽出（只搬不改）。
// 🔴 自由模式的记忆按角色分条存在独立存储：回滚必须**先写记忆、再落会话**（见 rollbackToCp）。
import { useState } from 'react'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import * as store from '@/lib/tavern/store'
import type { FreeSession } from '@/lib/tavern/types'

export function useTavernFreeCheckpoints({
  session, streaming, commit,
}: {
  session: FreeSession | null
  streaming: boolean
  commit: (next: FreeSession) => Promise<void>
}) {
  /** 「存检查点」的命名弹窗（null = 关着）—— F1 自由模式分支 */
  const [cpNaming, setCpNaming] = useState(false)

  // 🔴 与剧情模式的结构差异：剧情模式的记忆（`session.memory`）就在会话对象里，
  //    `store.rollbackToCheckpoint` 是个纯改对象的动作；自由模式的记忆**按角色分条存在独立存储**
  //    （`store.getMemory(charId)`）⇒ 存点要读齐 N 份、回滚要把 N 份**写回存储**。
  //    纯函数在 `store.*FreeCheckpoint/rollbackFreeToCheckpoint`，这里只做编排与落盘。

  /** 读齐这一场所有在场角色的记忆（含用户扮演那位 —— Ta 也有自己的记忆条目） */
  const readAllMemories = async (s: FreeSession) => {
    const list = await Promise.all(s.charIds.map(id => store.getMemory(id)))
    return list.filter((m): m is NonNullable<typeof m> => !!m)
  }

  /** 把一组记忆写回存储 —— 🔴 回滚链路上**必须先于会话落库**，任何失败都必须抛出以阻止会话单独回退 */
  const writeMemories = async (list: Awaited<ReturnType<typeof readAllMemories>>) => {
    await Promise.all(list.map(m => store.saveMemory(m)))
  }

  const saveCheckpoint = () => {
    if (session) setCpNaming(true)
  }

  const commitCheckpoint = (label: string) => {
    setCpNaming(false)
    if (!session) return
    const s = session
    void (async () => {
      try {
        const memories = await readAllMemories(s)
        await commit(store.addFreeCheckpoint(s, memories, label))
        showToast(`已存检查点（第 ${s.messages.length} 条，含 ${memories.length} 位角色的记忆）`, 'info')
      } catch (e) {
        showToast(`存检查点失败：${e instanceof Error ? e.message : String(e)}`, 'error')
      }
    })()
  }

  const rollbackToCp = async (cpId: string) => {
    if (!session || streaming) return
    const s = session
    const cp = (s.checkpoints ?? []).find(c => c.id === cpId)
    if (!cp) return
    const name = cp.label || `第 ${cp.messageCount} 条`
    const okGo = await confirmDialog({
      title: `回到「${name}」？`,
      message: [
        `消息会截回 ${cp.messageCount} 条；${cp.memories.length} 位角色的记忆与本场数值也一并还原到那一刻。`,
        // 🔴 必须明说：自由模式的记忆是**角色级、跨会话共享**的 —— 回滚会连带改动其他对话里同一角色记得的事
        '注意：角色记忆是跨会话共享的，这次回滚也会影响这位角色在别的对话里的记忆。',
        '回滚前会自动留一份当前进度 —— 不满意可以点「撤销上次回滚」退回来。',
      ].join('\n'),
      confirmText: '回到这里',
    })
    if (!okGo) return
    try {
      const cur = await readAllMemories(s)
      const r = store.rollbackFreeToCheckpoint(s, cpId, cur)
      if (!r) return
      // 🔴 顺序有讲究：**先写记忆、再落会话**。反过来的话，中途失败会留下
      //    「会话已退回去、记忆没退」——Ta 会记得那些已经不存在的事（比反过来更难发现）。
      await writeMemories(r.restore)
      await commit(r.session)
      showToast(`已回到「${name}」（可撤销）`)
    } catch (e) {
      showToast(`回滚失败：${e instanceof Error ? e.message : String(e)}（原会话未改写）`, 'error')
    }
  }

  const undoRollbackCp = async () => {
    if (!session?.undoSnapshot) return
    const r = store.undoFreeRollback(session)
    if (!r) return
    try {
      await writeMemories(r.restore)
      await commit(r.session)
      showToast('已撤销这次回滚')
    } catch (e) {
      showToast(`撤销回滚失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    }
  }

  const dropCp = (cpId: string) => {
    if (!session) return
    void commit(store.dropFreeCheckpoint(session, cpId))
  }

  return {
    cpNaming, setCpNaming, saveCheckpoint, commitCheckpoint, rollbackToCp, undoRollbackCp, dropCp,
  }
}
