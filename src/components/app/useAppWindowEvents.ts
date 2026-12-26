import { useEffect, useState } from 'react'
import { OPEN_COMMUNITY_EVENT } from '@/lib/community/entry'
import { LS_SPRITE_ENABLED } from '@/lib/constants'
import { pageNavigationIntent, type NavigationIntent } from '@/lib/app/referenceIntent'
import type { VisCtx } from '@/lib/schema'
import { peekHelpRequest, subscribeHelpRequests } from '@/lib/help/helpNav'
import { hasSelfGuide, subscribeSelfGuides } from '@/lib/help/selfGuideRegistry'
import { getActiveOverlayScope } from '@/lib/app/overlayScope'
import { hasBlockingWorkspaceOverlay, isEditableTarget, resolveWorkspaceEscapeAction } from '@/lib/app/escapeBack'

/**
 * 全局窗口事件与浮层状态（投稿广场事件、看板娘开关、Ctrl/Cmd+K 搜索、yfe:navigate、跨页帮助投递）。
 */
export function useAppWindowEvents(opts: {
  visCtx: VisCtx
  activeTab: string
  projectId: string | null
  bossCovered: boolean
  hasReturnHistory: boolean
  navRequest: (intent: NavigationIntent) => void
  navigate: (id: string) => void
  onGoBack: () => void
  onExitProject: () => void
  setSearchOpen: React.Dispatch<React.SetStateAction<boolean>>
}) {
  const { visCtx, activeTab, projectId, bossCovered, hasReturnHistory, navRequest, navigate, onGoBack, onExitProject, setSearchOpen } = opts
  const [communityOpen, setCommunityOpen] = useState(false)
  const [spriteEnabled, setSpriteEnabled] = useState(() => localStorage.getItem(LS_SPRITE_ENABLED) !== '0')
  const [, bumpSelfGuide] = useState(0)

  useEffect(() => {
    const onSetting = (e: Event) => { setSpriteEnabled((e as CustomEvent<boolean>).detail) }
    window.addEventListener('jiewenji:sprite-setting', onSetting)
    return () => window.removeEventListener('jiewenji:sprite-setting', onSetting)
  }, [])

  useEffect(() => {
    const onOpen = () => setCommunityOpen(true)
    window.addEventListener(OPEN_COMMUNITY_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_COMMUNITY_EVENT, onOpen)
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'k') return
      if (!projectId || bossCovered || getActiveOverlayScope() !== null) return
      if (document.querySelector('[role="dialog"]')) return
      e.preventDefault()
      setSearchOpen(o => !o)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [visCtx, projectId, bossCovered, setSearchOpen])

  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const isComposing = e.isComposing || e.keyCode === 229
      const action = resolveWorkspaceEscapeAction({
        inProject: Boolean(projectId),
        bossCovered,
        defaultPrevented: e.defaultPrevented,
        isComposing,
        repeat: e.repeat,
        hasModifier: e.altKey || e.ctrlKey || e.metaKey || e.shiftKey,
        hasBlockingOverlay: hasBlockingWorkspaceOverlay(document, getActiveOverlayScope()),
        isEditableFocused: isEditableTarget(document.activeElement) || isEditableTarget(e.target),
        hasReturnHistory,
      })
      if (action === 'ignore') return
      if (action === 'blur') {
        e.preventDefault()
        const active = document.activeElement
        if (active instanceof HTMLElement) active.blur()
        return
      }
      if (action === 'back') {
        e.preventDefault()
        onGoBack()
        return
      }
      e.preventDefault()
      onExitProject()
    }
    window.addEventListener('keydown', onEsc)
    return () => window.removeEventListener('keydown', onEsc)
  }, [projectId, bossCovered, hasReturnHistory, onGoBack, onExitProject])

  useEffect(() => {
    const onNav = (e: Event) => {
      const intent = pageNavigationIntent((e as CustomEvent).detail)
      if (intent) navRequest(intent)
    }
    window.addEventListener('yfe:navigate', onNav as EventListener)
    return () => window.removeEventListener('yfe:navigate', onNav as EventListener)
  }, [navRequest])

  useEffect(() => subscribeSelfGuides(() => bumpSelfGuide(n => n + 1)), [])

  useEffect(() => subscribeHelpRequests(() => {
    const article = peekHelpRequest('article')
    if (article) { navigate('guide'); return }
    const guide = peekHelpRequest('guide')
    if (guide && guide.kind === 'guide' && guide.tabId !== activeTab) navigate(guide.tabId)
  }), [navigate, activeTab])

  return { communityOpen, setCommunityOpen, spriteEnabled, selfGuideReady: hasSelfGuide(activeTab) }
}
