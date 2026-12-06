/**
 * Typed Web Worker 调度桥（带 Node / 无 Worker 环境透明直调降级）。
 */
import {
  createComputeDispatcher,
  type ComputeTaskName,
  type ComputeTaskPayloads,
  type ComputeTaskResults,
} from '@/lib/workers/computeKernel'

interface PendingCall {
  resolve: (value: unknown) => void
  reject: (reason?: unknown) => void
}

interface WorkerReply {
  id: number
  ok: boolean
  result?: unknown
  error?: string
}

const directDispatch = createComputeDispatcher()
const MAX_WORKER_FAILURES = 3
let workerInstance: Worker | null = null
let workerFailures = 0
let nextRequestId = 1
const pendingCalls = new Map<number, PendingCall>()

function rejectAllPending(err: Error) {
  for (const [, p] of pendingCalls) p.reject(err)
  pendingCalls.clear()
}

function getOrStartWorker(): Worker | null {
  if (workerFailures >= MAX_WORKER_FAILURES || typeof Worker === 'undefined') return null
  if (workerInstance) return workerInstance
  try {
    const w = new Worker(new URL('./computeWorker.ts', import.meta.url), { type: 'module' })
    w.addEventListener('message', (event: MessageEvent<WorkerReply>) => {
      const reply = event.data
      if (!reply || typeof reply.id !== 'number') return
      const pending = pendingCalls.get(reply.id)
      if (!pending) return
      pendingCalls.delete(reply.id)
      if (reply.ok) pending.resolve(reply.result)
      else pending.reject(new Error(reply.error || 'Worker task failed'))
    })
    w.addEventListener('error', () => {
      workerFailures++
      workerInstance = null
      try { w.terminate?.() } catch { /* 忽略终止异常 */ }
      rejectAllPending(new Error('Compute worker failed'))
    })
    workerInstance = w
    return w
  } catch {
    workerFailures++
    return null
  }
}

export async function runComputeTask<K extends ComputeTaskName>(
  task: K,
  payload: ComputeTaskPayloads[K],
  transfer?: Transferable[],
): Promise<ComputeTaskResults[K]> {
  const worker = getOrStartWorker()
  if (!worker) {
    return directDispatch(task, payload)
  }
  const id = nextRequestId++
  return new Promise<ComputeTaskResults[K]>((resolve, reject) => {
    pendingCalls.set(id, {
      resolve: resolve as (value: unknown) => void,
      reject,
    })
    try {
      worker.postMessage({ id, task, payload }, transfer ?? [])
    } catch {
      pendingCalls.delete(id)
      resolve(directDispatch(task, payload))
    }
  }).catch(() => {
    // Worker 启动或执行失败时退回主线程直调，确保核心功能零中断
    return directDispatch(task, payload)
  })
}
