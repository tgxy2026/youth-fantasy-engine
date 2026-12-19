/**
 * 插图入口按钮 · 就绪订阅（4.0 · Phase E）
 *
 * 读取全局插图配置并跟随保存事件刷新：未配置可用后端时，入口按钮置灰并写明「去配置」。
 */
import { useEffect, useState } from 'react'
import { ILLUSTRATION_CONFIG_EVENT, illustrationReady, loadIllustrationConfig } from '@/lib/illustration/config'

export function useIllustrationReady(): { ready: boolean; reason: string } {
  const [state, setState] = useState({ ready: false, reason: '正在读取插图配置…' })
  useEffect(() => {
    let alive = true
    const refresh = () => {
      void loadIllustrationConfig()
        .then(cfg => {
          if (!alive) return
          const r = illustrationReady(cfg)
          setState({ ready: r.ok, reason: r.reason })
        })
        .catch(() => { if (alive) setState({ ready: false, reason: '插图配置读取失败' }) })
    }
    refresh()
    window.addEventListener(ILLUSTRATION_CONFIG_EVENT, refresh)
    return () => {
      alive = false
      window.removeEventListener(ILLUSTRATION_CONFIG_EVENT, refresh)
    }
  }, [])
  return state
}
