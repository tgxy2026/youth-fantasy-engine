import {
  createComputeDispatcher,
  type ComputeTaskName,
  type ComputeTaskPayloads,
  type ComputeTaskResults,
} from '@/lib/workers/computeKernel'

interface WorkerRequest<K extends ComputeTaskName = ComputeTaskName> {
  id: number
  task: K
  payload: ComputeTaskPayloads[K]
}

interface WorkerResponse<K extends ComputeTaskName = ComputeTaskName> {
  id: number
  ok: boolean
  result?: ComputeTaskResults[K]
  error?: string
}

const dispatch = createComputeDispatcher()
const workerScope = globalThis as unknown as {
  postMessage: (message: WorkerResponse) => void
}

globalThis.addEventListener('message', (event: Event) => {
  const msg = (event as MessageEvent<WorkerRequest>).data
  if (!msg || typeof msg.id !== 'number') return
  try {
    const result = dispatch(msg.task, msg.payload)
    workerScope.postMessage({ id: msg.id, ok: true, result })
  } catch (err) {
    workerScope.postMessage({
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    })
  }
})
