/**
 * 角色小传的**卡片级动作**（从 `CharacterBioPage.tsx` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 三件事：导出 Markdown、把某个角色卡建成小传（或切过去）、删除整份小传。
 * 都是「对着角色卡/小传整体」的操作，与节点轴无关，独立后页面只留状态与布局。
 *
 * 🔴 搬动时保住的红线：
 *   · 删除小传**不删角色卡档案**，确认文案要写明；有未保存正文时切换要先问一次；
 *   · 新建小传写库失败只提示，不切换选中；
 *   · Markdown 导出用当前草稿（作者看到什么就导出什么）。
 */
import type { Dispatch, SetStateAction } from 'react'
import type { CardRecord } from '@/lib/types'
import { deleteBiography, formatBiographyMarkdown, saveBiographyProse, type CharacterBiography } from '@/lib/settings/charBiography'
import { tierLabelOf } from '@/lib/settings/charBioText'
import { downloadText } from '@/lib/storage/zip'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'

type Args = {
  cards: CardRecord[]
  selectedCard: CardRecord | null
  selectedBio: CharacterBiography | null
  proseDraft: string
  proseDirty: boolean
  activeId: string | null
  bios: Record<string, CharacterBiography>
  bioCardIdsSet: Set<string>
  addingBio: boolean
  setBios: Dispatch<SetStateAction<Record<string, CharacterBiography>>>
  setActiveId: (id: string | null) => void
  setAddingBio: (adding: boolean) => void
  setAddModalOpen: (open: boolean) => void
  setQuery: (q: string) => void
  switchCharacter: (id: string) => Promise<void>
}

export function useCharacterBioCards({
  cards, selectedCard, selectedBio, proseDraft, proseDirty, activeId, bios, bioCardIdsSet,
  addingBio, setBios, setActiveId, setAddingBio, setAddModalOpen, setQuery, switchCharacter,
}: Args) {
  const handleExportMd = () => {
    if (!selectedCard || !selectedBio) return
    const tier = tierLabelOf(selectedCard.tabId)
    const md = formatBiographyMarkdown(selectedCard.name, tier, { ...selectedBio, prose: proseDraft })
    downloadText(`${selectedCard.name}-角色小传.md`, md, 'text/markdown;charset=utf-8')
    showToast('已导出 Markdown 角色小传', 'success')
  }

  const handlePickCharacterForBio = async (card: CardRecord) => {
    if (addingBio) return
    if (bioCardIdsSet.has(card.id)) {
      setAddModalOpen(false)
      setQuery('')
      await switchCharacter(card.id)
      return
    }
    if (proseDirty && selectedCard) {
      const leave = await confirmDialog({
        title: '小传正文尚未保存',
        message: `「${selectedCard.name}」的小传正文有未保存改动，切换角色会丢弃这些改动。是否继续？`,
        confirmText: '放弃改动并切换',
        cancelText: '留在本角色',
      })
      if (!leave) return
    }
    setAddingBio(true)
    try {
      const r = await saveBiographyProse(card.id, '')
      if (!r.ok || !r.bio) {
        showToast('创建角色小传失败，请重试', 'error')
        return
      }
      setBios(prev => ({ ...prev, [card.id]: r.bio! }))
      setQuery('')
      setActiveId(card.id)
      setAddModalOpen(false)
      showToast(`已为「${card.name}」建立角色小传，可开始编写`, 'success')
    } finally {
      setAddingBio(false)
    }
  }

  const handleDeleteBiography = async (card: CardRecord) => {
    const hasSavedBio = bioCardIdsSet.has(card.id)
    if (!hasSavedBio) {
      if (activeId === card.id) setActiveId(cards.find(c => c.id !== card.id && bioCardIdsSet.has(c.id))?.id ?? null)
      return
    }
    const okDel = await confirmDialog({
      title: '删除角色小传',
      message: `确定删除「${card.name}」的角色小传正文与全部重要节点吗？\n此操作不会删除原角色卡档案。`,
      confirmText: '确认删除小传',
      danger: true,
    })
    if (!okDel) return
    const r = await deleteBiography(card.id)
    if (!r.ok) { showToast('删除角色小传失败，请重试', 'error'); return }
    const nextMap = { ...bios }
    delete nextMap[card.id]
    setBios(nextMap)
    if (activeId === card.id) {
      setActiveId(cards.find(c => c.id !== card.id && (c.id in nextMap))?.id ?? null)
    }
    showToast(`已删除「${card.name}」的角色小传`, 'success')
  }

  return { handleExportMd, handlePickCharacterForBio, handleDeleteBiography }
}
