/**
 * M4｜紧凑单行番茄冲刺计时条（可折叠，不挤压正文；切页签不中断）
 * 文案严格对齐 4.1.4 Step 1 定稿。
 */
import { useCallback, useEffect, useState } from 'react'
import { Pause, Play, Square, Timer } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { showToast } from '@/components/dialogs/dialogs'
import { startVisibleInterval } from '@/lib/app/visibleInterval'
import {
  SPRINT_PRESETS,
  computeSprintDelta,
  computeSprintRemainingMs,
  createSprintStartState,
  formatSprintClock,
  formatSprintFinishToast,
  loadWordSprintState,
  pauseSprintState,
  resumeSprintState,
  saveWordSprintState,
  type SprintPresetMin,
  type WordSprintState,
} from '@/lib/app/wordSprint'

interface Props {
  projectId?: string
  currentWords: number
  className?: string
  /** 紧凑内联形态：可直接嵌入页头操作区，减少首屏整行高度占用 */
  compact?: boolean
}

export default function WordSprintBar({ projectId, currentWords, className = '', compact = false }: Props) {
  const [state, setState] = useState<WordSprintState>(() => loadWordSprintState(projectId))
  const [preset, setPreset] = useState<SprintPresetMin>(() => loadWordSprintState(projectId).durationMin)
  const [targetInput, setTargetInput] = useState<string>(() => {
    const s = loadWordSprintState(projectId)
    return s.targetWords > 0 ? String(s.targetWords) : ''
  })
  const [remainingMs, setRemainingMs] = useState<number>(() => computeSprintRemainingMs(loadWordSprintState(projectId)))

  const persist = useCallback((next: WordSprintState) => {
    setState(next)
    saveWordSprintState(next, projectId)
    setRemainingMs(computeSprintRemainingMs(next))
  }, [projectId])

  useEffect(() => {
    if (state.status !== 'running') return
    const tick = () => {
      const left = computeSprintRemainingMs(state)
      setRemainingMs(left)
      if (left <= 0) {
        const delta = computeSprintDelta(state, currentWords)
        showToast(formatSprintFinishToast(state.durationMin, delta, state.targetWords), 'success')
        persist({
          ...state,
          status: 'idle',
          remainingMs: state.durationMin * 60_000,
        })
      }
    }
    tick()
    return startVisibleInterval(tick, 1000)
  }, [state, currentWords, persist])

  const delta = computeSprintDelta(state, currentWords)

  const handleStart = () => {
    const target = Math.max(0, Math.floor(Number(targetInput) || 0))
    persist(createSprintStartState(preset, currentWords, target))
  }

  const handleStop = () => {
    if (state.status !== 'idle') {
      showToast(formatSprintFinishToast(state.durationMin, delta, state.targetWords), 'info')
    }
    persist({
      status: 'idle',
      durationMin: preset,
      targetWords: Math.max(0, Math.floor(Number(targetInput) || 0)),
      startWords: currentWords,
      startedAt: 0,
      remainingMs: preset * 60_000,
    })
  }

  return (
    <div className={`flex flex-wrap items-center gap-1.5 rounded-lg border border-ink-700/70 ${compact ? 'bg-ink-900/55 px-2.5 py-1' : 'yfe-surface-2 px-3 py-1.5'} text-12 ${className}`}>
      <span className="inline-flex items-center gap-1 text-amber font-medium shrink-0">
        <Timer size={13} /> {compact ? '冲刺' : '番茄冲刺'}
      </span>

      {state.status === 'idle' ? (
        <>
          <div className="flex items-center gap-1">
            {SPRINT_PRESETS.map(min => (
              <Button
                key={min}
                variant="toggle"
                size="xs"
                selected={preset === min}
                onClick={() => setPreset(min)}
              >
                {compact ? `${min}分` : `${min} 分钟`}
              </Button>
            ))}
          </div>
          {!compact && (
            <input
              type="number"
              min={0}
              max={50000}
              value={targetInput}
              onChange={e => setTargetInput(e.target.value)}
              placeholder="字数目标（可选）"
              className="w-32 h-7 px-2 rounded-md bg-ink-900/75 border border-ink-700 text-11 text-ink-100 placeholder:text-ink-500 outline-none focus:border-amber/50"
            />
          )}
          <Button variant="primary" size="xs" onClick={handleStart}>
            <Play size={11} /> 开始
          </Button>
        </>
      ) : (
        <>
          <span className="text-ink-100 ws-num text-11">
            {state.status === 'paused' ? '已暂停' : '冲刺中'} · {formatSprintClock(remainingMs)} · +{delta} 字
            {state.targetWords > 0 ? ` / ${state.targetWords}` : ''}
          </span>
          <div className="flex items-center gap-1">
            {state.status === 'running' ? (
              <Button variant="secondary" size="xs" onClick={() => persist(pauseSprintState(state))}>
                <Pause size={11} /> 暂停
              </Button>
            ) : (
              <Button variant="primary" size="xs" onClick={() => persist(resumeSprintState(state))}>
                <Play size={11} /> 继续
              </Button>
            )}
            <Button variant="secondary" size="xs" onClick={handleStop}>
              <Square size={10} /> 结束
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
