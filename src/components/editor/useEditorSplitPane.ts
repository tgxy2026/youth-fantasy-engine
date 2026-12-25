/**
 * 编辑区双栏分屏对照状态与数据加载（3.9.2 · Phase B2）。
 *
 * 支持四源对照：上一章正文 / 任意指定章节 / 本章绑定细纲 / 任意角色小传。
 * 严格遵循 `MAIN_MIN_W = 560`：宽窗停靠、窄窗降级为可收起侧抽屉。
 */
import { useEffect, useMemo, useState } from 'react'
import * as db from '@/lib/db'
import { loadScopedCardRecords } from '@/lib/collection/currentScope'
import type { Chapter, Volume } from '@/lib/types'
import { getTab } from '@/lib/schema'
import { orderedChapters } from '@/components/editor/novelEditorHelpers'
import { chapterContextSettingKey, normalizeChapterContextBinding } from '@/lib/revision/chapterContext'
import { loadTemplateDef } from '@/lib/templates/store'
import { loadFieldDefinitions } from '@/lib/templates/fieldDefinition'
import { resolveTemplateForTab } from '@/lib/templates/resolve'
import { readBiography, sortBioNodes, type CharacterBiography } from '@/lib/settings/charBiography'

export type SplitRefSource = 'prev-chapter' | 'any-chapter' | 'chapter-outline' | 'character-bio'

export interface SplitCharOption {
  id: string
  name: string
  tabId: string
}

interface Args {
  open: boolean
  projectId: string
  activeId: string | null
  volumes: Volume[]
  chapters: Chapter[]
}

export function useEditorSplitPane({ open, projectId, activeId, volumes, chapters }: Args) {
  const [source, setSource] = useState<SplitRefSource>('prev-chapter')
  const [targetChapterId, setTargetChapterId] = useState<string>('')
  const [targetCharId, setTargetCharId] = useState<string>('')
  const [outlineInfo, setOutlineInfo] = useState<{
    loading: boolean
    title: string
    groups: Array<{ label: string; value: string }>
    error?: string
  }>({ loading: false, title: '', groups: [] })
  const [charOptions, setCharOptions] = useState<SplitCharOption[]>([])
  const [bioInfo, setBioInfo] = useState<{
    loading: boolean
    bio: CharacterBiography | null
    error?: string
  }>({ loading: false, bio: null })

  const ordered = useMemo(() => orderedChapters(volumes, chapters), [volumes, chapters])
  const prevChapter = useMemo(() => {
    const idx = ordered.findIndex(c => c.id === activeId)
    return idx > 0 ? ordered[idx - 1] : null
  }, [ordered, activeId])

  useEffect(() => {
    if (!targetChapterId || !ordered.some(c => c.id === targetChapterId)) {
      const fallback = prevChapter ?? ordered.find(c => c.id !== activeId) ?? ordered[0]
      setTargetChapterId(fallback?.id ?? '')
    }
  }, [ordered, prevChapter, activeId, targetChapterId])

  const selectedChapter = useMemo(
    () => ordered.find(c => c.id === targetChapterId) ?? null,
    [ordered, targetChapterId],
  )

  // 加载本章绑定细纲
  useEffect(() => {
    if (!open || source !== 'chapter-outline' || !activeId) return
    let alive = true
    setOutlineInfo({ loading: true, title: '', groups: [] })
    void (async () => {
      try {
        const outlineTab = getTab('chapter-outline')
        const raw = await db.getSettingFor<unknown>(projectId, chapterContextSettingKey(activeId), null)
        const binding = normalizeChapterContextBinding(raw, projectId)
        if (!outlineTab || !binding.outlineId) {
          if (alive) setOutlineInfo({ loading: false, title: '当前章节未绑定细纲', groups: [] })
          return
        }
        const [cards, def, fieldDefinitions] = await Promise.all([
          db.getCardRecordsFor(projectId, outlineTab.id),
          loadTemplateDef(projectId, outlineTab.id),
          loadFieldDefinitions(projectId, outlineTab.id),
        ])
        const card = cards.find(c => c.id === binding.outlineId)
        if (!card) {
          if (alive) setOutlineInfo({ loading: false, title: '绑定的细纲卡不存在或已删除', groups: [] })
          return
        }
        const tpl = resolveTemplateForTab(outlineTab, {
          ...(def ? { def } : {}),
          ...(fieldDefinitions ? { fieldDefinitions } : {}),
        })
        const groups: Array<{ label: string; value: string }> = []
        for (const f of tpl.fields) {
          const val = (card.data?.[f.sourceKey] ?? card.data?.[f.id] ?? '').trim()
          if (val) groups.push({ label: f.label, value: val })
        }
        if (alive) setOutlineInfo({ loading: false, title: card.name, groups })
      } catch {
        if (alive) setOutlineInfo({ loading: false, title: '', groups: [], error: '读取本章细纲失败' })
      }
    })()
    return () => { alive = false }
  }, [open, source, projectId, activeId])

  // 加载角色选项
  useEffect(() => {
    if (!open || source !== 'character-bio') return
    let alive = true
    void Promise.all([
      loadScopedCardRecords('char-main', projectId),
      loadScopedCardRecords('char-secondary', projectId),
    ]).then(([main, sec]) => {
      if (!alive) return
      const list: SplitCharOption[] = [
        ...main.map(c => ({ id: c.id, name: c.name || c.id, tabId: 'char-main' })),
        ...sec.map(c => ({ id: c.id, name: c.name || c.id, tabId: 'char-secondary' })),
      ]
      setCharOptions(list)
      setTargetCharId(prev => (prev && list.some(c => c.id === prev) ? prev : (list[0]?.id ?? '')))
    }).catch(() => undefined)
    return () => { alive = false }
  }, [open, source, projectId])

  // 加载选中角色小传
  useEffect(() => {
    if (!open || source !== 'character-bio' || !targetCharId) return
    let alive = true
    setBioInfo({ loading: true, bio: null })
    void readBiography(targetCharId).then(bio => {
      if (alive) setBioInfo({ loading: false, bio })
    }).catch(() => {
      if (alive) setBioInfo({ loading: false, bio: null, error: '读取角色小传失败' })
    })
    return () => { alive = false }
  }, [open, source, targetCharId])

  const sortedBioNodes = useMemo(
    () => (bioInfo.bio ? sortBioNodes(bioInfo.bio.nodes) : []),
    [bioInfo.bio],
  )

  return {
    source, setSource,
    ordered,
    prevChapter,
    targetChapterId, setTargetChapterId, selectedChapter,
    outlineInfo,
    charOptions, targetCharId, setTargetCharId, bioInfo, sortedBioNodes,
  }
}
