import { useCallback, useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { Chapter, Volume } from '@/lib/types'
import * as db from '@/lib/db'
import { refreshVolumeTabs } from '@/lib/schema'
import { readSetPref, readStringPref } from '@/lib/settings/uiPrefs'
import { todayKey } from '@/lib/app/date'

interface Opts {
  lastChapterPrefKey: string
  collapsedPrefKey: string
  seenVolIdsRef: MutableRefObject<Set<string> | null>
  expandedRef: MutableRefObject<Set<string>>
  setVolumes: Dispatch<SetStateAction<Volume[]>>
  setChapters: Dispatch<SetStateAction<Chapter[]>>
  setActiveId: Dispatch<SetStateAction<string | null>>
  setExpanded: Dispatch<SetStateAction<Set<string>>>
  setExpandedPersist: (action: Set<string> | ((prev: Set<string>) => Set<string>)) => void
  persistCollapsed: (next: Set<string>, allVolIds: string[]) => void
  setLoaded: (v: boolean) => void
  setTodayWords: (v: number) => void
}

/** 编辑器卷章加载、默认落点章选择、跨视图卷同步与今日码字统计 */
export function useEditorVolumesLoad({
  lastChapterPrefKey, collapsedPrefKey, seenVolIdsRef, expandedRef,
  setVolumes, setChapters, setActiveId, setExpanded, setExpandedPersist,
  persistCollapsed, setLoaded, setTodayWords,
}: Opts) {
  const reloadVolumes = useCallback(async (): Promise<[Volume[], Chapter[]]> => {
    const [vols, chs] = await Promise.all([db.getAllVolumes(), db.getAllChapters()])
    setVolumes(vols)
    setChapters(chs)
    await refreshVolumeTabs()
    return [vols, chs]
  }, [setVolumes, setChapters])

  const pickInitialChapter = useCallback((chs: Chapter[]): Chapter | null => {
    if (chs.length === 0) return null
    const remembered = readStringPref(lastChapterPrefKey)
    if (remembered) {
      const hit = chs.find(c => c.id === remembered)
      if (hit) return hit
    }
    let latest = chs[0]
    for (const c of chs) if (c.updatedAt > latest.updatedAt) latest = c
    return latest
  }, [lastChapterPrefKey])

  const load = useCallback(async () => {
    const [vols, chs] = await reloadVolumes()
    if (vols.length > 0) {
      const allVolIds = vols.map(v => v.id)
      const targetCh = pickInitialChapter(chs)
      const targetVolId = targetCh?.volumeId ?? null
      if (!seenVolIdsRef.current) {
        const collapsed = new Set(readSetPref(collapsedPrefKey) ?? [])
        const next = new Set(allVolIds.filter(id => !collapsed.has(id)))
        if (targetVolId) next.add(targetVolId)
        expandedRef.current = next
        setExpanded(next)
        persistCollapsed(next, allVolIds)
      } else {
        const seen = seenVolIdsRef.current
        const fresh = allVolIds.filter(id => !seen.has(id))
        if (fresh.length > 0) {
          const next = new Set(expandedRef.current)
          for (const id of fresh) next.add(id)
          expandedRef.current = next
          setExpanded(next)
          persistCollapsed(next, allVolIds)
        }
      }
      seenVolIdsRef.current = new Set(allVolIds)
      if (chs.length > 0) {
        setActiveId(cur => cur ?? targetCh?.id ?? null)
      }
    }
    setLoaded(true)
  }, [reloadVolumes, pickInitialChapter, collapsedPrefKey, persistCollapsed, seenVolIdsRef, expandedRef, setExpanded, setActiveId, setLoaded])

  useEffect(() => {
    const onVol = (event: Event) => {
      if ((event as CustomEvent<{ agentSource?: boolean }>).detail?.agentSource) return
      void reloadVolumes().then(([vols]) => {
        const seen = seenVolIdsRef.current
        if (!seen) return
        const fresh = vols.filter(v => !seen.has(v.id))
        if (fresh.length > 0) {
          for (const v of fresh) seen.add(v.id)
          setExpandedPersist(prev => {
            const n = new Set(prev)
            for (const v of fresh) n.add(v.id)
            return n
          })
        }
      })
    }
    window.addEventListener('yfe:volumes-changed', onVol)
    return () => window.removeEventListener('yfe:volumes-changed', onVol)
  }, [reloadVolumes, setExpandedPersist, seenVolIdsRef])

  const loadTodayWords = useCallback(async () => {
    const stats = await db.getDailyStats()
    setTodayWords(stats.find(s => s.date === todayKey())?.words ?? 0)
  }, [setTodayWords])

  useEffect(() => { void load(); void loadTodayWords() }, [load, loadTodayWords])

  return { reloadVolumes, load, loadTodayWords }
}
