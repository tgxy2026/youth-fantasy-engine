/**
 * 角色小传的**节点与 AI 动作**（从 `CharacterBioPage.tsx` 拆出的，2026-11-28 · 3.8.0 拆分收尾）。
 *
 * 【为什么拆】3.8.0 收官后页面仍有 1065 行。节点 CRUD 与两条 AI 链路（从正文抽取节点 /
 *   起草·续写小传）共 ~190 行纯逻辑，和布局无关；独立后页面只留状态与 JSX。
 *
 * 🔴 搬动时逐条保住的红线：
 *   · 所有写库动作走 `charBiography` 的原子接口；失败只提示，不动原内容；
 *   · 删除节点要二次确认，且明说「不影响小传正文或章节正文」；
 *   · 批量抽取的候选必须**标重复**且默认只勾非重复项；追加时带 `lastScannedChapterNo`；
 *   · AI 调用前 `captureOwnedOperation` 认主，回来先 `assertCurrent`（切项目就作废）；
 *   · ACP 文本只在 `viaAcp && generation` 时注入，`askOnce` 保持 true。
 */
import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import * as db from '@/lib/db'
import type { CardRecord, Chapter } from '@/lib/types'
import { captureOwnedOperation } from '@/lib/storage/ownedOperation'
import { readAliases } from '@/lib/settings/aliases'
import type { CharacterBiography, BioEventNode } from '@/lib/settings/charBiography'
import {
  appendBioNodes, deleteBioNode, emptyBiography, isDuplicateBioNode, readAllBiographies,
  reorderCharacterPrequelNode, upsertBioNode,
} from '@/lib/settings/charBiography'
import type { StateRecord } from '@/lib/settings/stateTrack'
import { aiComposeBiography, aiExtractBioNodes } from '@/lib/aiTasks/charBiographyAI'
import { acpStructuredText } from '@/lib/agentHost/acpStructured'
import { confirmDialog, showToast } from '@/components/dialogs/dialogs'
import { AI_ASSIST_ONLY_HINT, isAiAssistOnly } from '@/lib/ai/aiModePolicy'
import type { ScanCandidate } from '@/components/world/CharacterBioPanels'
import { summarizeCardData, tierLabelOf } from '@/lib/settings/charBioText'

type Args = {
  selectedCard: CardRecord | null
  selectedBio: CharacterBiography | null
  sortedNodes: BioEventNode[]
  chapters: { chapter: Chapter; chapterNo: number }[]
  resolvedTagNames: string[]
  proseDraft: string
  charStates: StateRecord[]
  writingReady: boolean
  viaAcp: boolean
  agentName: string | null
  generation: string | null
  allPrequelCount: number
  scanCandidates: ScanCandidate[] | null
  scanPicked: Set<string>
  scanMaxChapterNo: number
  scanning: boolean
  composing: boolean
  nodeSaving: boolean
  editingNode: BioEventNode | null
  abortRef: MutableRefObject<AbortController | null>
  setBios: Dispatch<SetStateAction<Record<string, CharacterBiography>>>
  setFormOpen: (open: boolean) => void
  setEditingNode: (node: BioEventNode | null) => void
  setNodeSaving: (saving: boolean) => void
  setScanning: (scanning: boolean) => void
  setScanCandidates: (c: ScanCandidate[] | null) => void
  setScanPicked: Dispatch<SetStateAction<Set<string>>>
  setScanMaxChapterNo: (n: number) => void
  setComposing: (composing: boolean) => void
  setComposePreview: (p: { mode: 'draft' | 'continue'; text: string } | null) => void
  setScanOpen: (open: boolean) => void
}

export function useCharacterBioNodes({
  selectedCard, selectedBio, sortedNodes, chapters, resolvedTagNames, proseDraft, charStates,
  writingReady, viaAcp, agentName, generation, allPrequelCount,
  scanCandidates, scanPicked, scanMaxChapterNo, scanning, composing, nodeSaving, editingNode, abortRef,
  setBios, setFormOpen, setEditingNode, setNodeSaving, setScanning, setScanCandidates,
  setScanPicked, setScanMaxChapterNo, setComposing, setComposePreview, setScanOpen,
}: Args) {
  const refreshSelectedBio = useCallback(async (characterId: string) => {
    const fresh = await readAllBiographies()
    setBios(fresh)
    if (!fresh[characterId]) {
      setBios(prev => ({ ...prev, [characterId]: emptyBiography(characterId) }))
    }
  }, [setBios])

  const handleSaveNode = async (node: BioEventNode) => {
    if (!selectedCard || nodeSaving) return
    setNodeSaving(true)
    try {
      const r = await upsertBioNode(selectedCard.id, node)
      if (!r.ok) { showToast('保存节点失败，请重试', 'error'); return }
      await refreshSelectedBio(selectedCard.id)
      setFormOpen(false)
      setEditingNode(null)
      showToast(editingNode ? '已更新重要节点' : '已添加重要节点', 'success')
    } finally {
      setNodeSaving(false)
    }
  }

  const handleDeleteNode = async (node: BioEventNode) => {
    if (!selectedCard) return
    const okDel = await confirmDialog({
      title: '删除重要节点',
      message: `确定删除节点「${node.title}」吗？删除后不会影响小传正文或章节正文。`,
      confirmText: '确认删除',
    })
    if (!okDel) return
    const r = await deleteBioNode(selectedCard.id, node.id)
    if (!r.ok) { showToast('删除节点失败，请重试', 'error'); return }
    await refreshSelectedBio(selectedCard.id)
    showToast('已删除该节点', 'success')
  }

  const handleReorderPrequel = async (nodeId: string, dir: -1 | 1) => {
    if (!selectedCard) return
    const r = await reorderCharacterPrequelNode(selectedCard.id, nodeId, dir)
    if (!r.ok) { showToast('调整顺序失败', 'error'); return }
    await refreshSelectedBio(selectedCard.id)
  }

  const handlePromoteStates = async (nodes: BioEventNode[]) => {
    if (!selectedCard || nodes.length === 0) return
    setNodeSaving(true)
    try {
      const r = await appendBioNodes(selectedCard.id, nodes)
      if (!r.ok) { showToast('引入状态记录失败', 'error'); return }
      await refreshSelectedBio(selectedCard.id)
      showToast(`已引入 ${r.appended} 条节点${r.skippedDup ? `（跳过 ${r.skippedDup} 条重复）` : ''}`, 'success')
    } finally {
      setNodeSaving(false)
    }
  }

  const buildAcpText = (owner: ReturnType<typeof captureOwnedOperation>, signal: AbortSignal) => {
    if (!viaAcp || !generation) return undefined
    return acpStructuredText({
      task: 'char-bio',
      generation,
      agentName: agentName ?? 'ACP Agent',
      signal,
      assertCurrent: () => owner.assertCurrent(),
      ask: confirmDialog,
      askOnce: true,
    })
  }

  const handleScanChapters = async (fromNo: number, toNo: number) => {
    if (!selectedCard || scanning || !writingReady) return
    const slice = chapters.filter(x => x.chapterNo >= fromNo && x.chapterNo <= toNo && x.chapter.content.trim())
    if (slice.length === 0) {
      showToast('所选章号范围内没有可扫描的正文', 'info')
      return
    }
    const ctrl = new AbortController()
    abortRef.current = ctrl
    const owner = captureOwnedOperation(db.getCurrentProjectId())
    setScanning(true)
    setScanCandidates(null)
    setScanPicked(new Set())
    try {
      const acpText = buildAcpText(owner, ctrl.signal)
      const res = await aiExtractBioNodes(
        {
          characterName: selectedCard.name,
          aliases: readAliases(selectedCard.tabId, selectedCard.data),
          chapters: slice.map(x => ({ chapterNo: x.chapterNo, title: x.chapter.title, content: x.chapter.content })),
          existingTitles: sortedNodes.map(n => n.title),
          allowedTags: resolvedTagNames,
        },
        { signal: ctrl.signal, ...(acpText ? { acpText } : {}) },
      )
      owner.assertCurrent()
      if (res.outcome === 'cancelled') { showToast('已取消抽取', 'info'); return }
      if (res.outcome !== 'completed') { showToast(res.error || '抽取失败，请重试', 'error'); return }

      const existing = selectedBio?.nodes ?? []
      const candidates: ScanCandidate[] = res.nodes.map((node, i) => {
        const dup = isDuplicateBioNode(existing, {
          phase: node.chapterNo > 0 ? 'story' : 'prequel',
          chapterNo: node.chapterNo,
          title: node.title,
          summary: node.summary,
        })
        return { key: `scan-${i}-${node.chapterNo}-${node.title}`, node, duplicate: dup }
      })
      setScanCandidates(candidates)
      setScanMaxChapterNo(toNo)
      setScanPicked(new Set(candidates.filter(c => !c.duplicate).map(c => c.key)))
    } catch (e) {
      showToast(e instanceof Error ? e.message : '抽取失败', 'error')
    } finally {
      setScanning(false)
    }
  }

  const handleApplyScan = async () => {
    if (!selectedCard || !scanCandidates) return
    const chosen = scanCandidates.filter(c => !c.duplicate && scanPicked.has(c.key))
    if (chosen.length === 0) return
    const chByNo = new Map(chapters.map(x => [x.chapterNo, x.chapter.id]))
    const toAppend = chosen.map(c => ({
      phase: (c.node.chapterNo > 0 ? 'story' : 'prequel') as 'story' | 'prequel',
      chapterId: chByNo.get(c.node.chapterNo),
      chapterNo: c.node.chapterNo,
      title: c.node.title,
      summary: c.node.summary,
      tag: c.node.tag,
      source: 'batch-scan' as const,
      evidence: c.node.evidence,
    }))
    const built = toAppend.map((x, idx) => ({
      id: `bio-scan-${Date.now().toString(36)}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      phase: x.phase,
      ...(x.chapterId ? { chapterId: x.chapterId } : {}),
      chapterNo: x.phase === 'story' ? x.chapterNo : 0,
      order: allPrequelCount + idx,
      title: x.title,
      summary: x.summary,
      tag: x.tag,
      source: x.source,
      evidence: x.evidence,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }))
    const r = await appendBioNodes(selectedCard.id, built, { lastScannedChapterNo: scanMaxChapterNo })
    if (!r.ok) { showToast('追加节点失败，请重试', 'error'); return }
    await refreshSelectedBio(selectedCard.id)
    setScanCandidates(null)
    setScanPicked(new Set())
    setScanOpen(false)
    showToast(`已追加 ${r.appended} 条重要节点${r.overflow ? `（超出上限未保留 ${r.overflow} 条）` : ''}`, 'success')
  }

  const handleCompose = async (mode: 'draft' | 'continue') => {
    if (isAiAssistOnly()) { showToast(AI_ASSIST_ONLY_HINT, 'info'); return }
    if (!selectedCard || composing || !writingReady) return
    const ctrl = new AbortController()
    abortRef.current = ctrl
    const owner = captureOwnedOperation(db.getCurrentProjectId())
    setComposing(true)
    try {
      const acpText = buildAcpText(owner, ctrl.signal)
      const res = await aiComposeBiography(
        {
          characterName: selectedCard.name,
          tierLabel: tierLabelOf(selectedCard.tabId),
          mode,
          cardSummary: summarizeCardData(selectedCard),
          existingProse: proseDraft,
          nodes: sortedNodes.map(n => ({
            phase: n.phase, chapterNo: n.chapterNo, storyTime: n.storyTime,
            title: n.title, summary: n.summary, tag: n.tag,
          })),
          stateLines: charStates.map(s => `第${s.chapterNo || '?'}章：${s.state}${s.previous ? `（原：${s.previous}）` : ''}`),
        },
        { signal: ctrl.signal, ...(acpText ? { acpText } : {}) },
      )
      owner.assertCurrent()
      if (res.outcome === 'cancelled') { showToast('已取消生成', 'info'); return }
      if (res.outcome !== 'completed' || !res.text) {
        showToast(res.error || '未能生成有效小传内容，请重试', 'error')
        return
      }
      setComposePreview({ mode, text: res.text })
    } catch (e) {
      showToast(e instanceof Error ? e.message : '生成小传失败', 'error')
    } finally {
      setComposing(false)
    }
  }

  return {
    refreshSelectedBio,
    handleSaveNode, handleDeleteNode, handleReorderPrequel, handlePromoteStates,
    handleScanChapters, handleApplyScan, handleCompose,
  }
}
