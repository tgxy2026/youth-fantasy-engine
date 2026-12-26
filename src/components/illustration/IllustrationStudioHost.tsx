/**
 * AI 插图工坊按需宿主：仅订阅轻量会话状态，首次打开后才懒加载 IllustrationStudio 主体。
 */
import { lazy, Suspense, useEffect, useState } from 'react'
import { getIllustrationSession, subscribeIllustrationSession } from '@/lib/illustration/session'

const LazyIllustrationStudio = lazy(() => import('./IllustrationStudio'))

export default function IllustrationStudioHost() {
  const [mounted, setMounted] = useState(() => getIllustrationSession().open)

  useEffect(() => {
    if (mounted) return
    return subscribeIllustrationSession(() => {
      if (getIllustrationSession().open) setMounted(true)
    })
  }, [mounted])

  if (!mounted) return null
  return (
    <Suspense fallback={null}>
      <LazyIllustrationStudio />
    </Suspense>
  )
}
