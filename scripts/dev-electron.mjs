#!/usr/bin/env node
/**
 * 跨平台 Electron 开发启动器：先起 Vite，端口就绪后再拉起桌面壳。
 * 替代原来的 `vite & ELECTRON_START_URL=... electron .`（POSIX 专用写法）。
 */
import { spawn } from 'node:child_process'
import electronPath from 'electron'

const PORT = 5199
const origin = `http://127.0.0.1:${PORT}`
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT)], {
  stdio: 'inherit',
})

let electron = null
let stopping = false

function stop(code) {
  if (stopping) return
  stopping = true
  electron?.kill()
  vite.kill()
  process.exitCode = code
}

async function waitForServer(deadlineMs) {
  const until = Date.now() + deadlineMs
  while (Date.now() < until) {
    if (vite.exitCode !== null) return false
    try {
      const res = await fetch(origin, { method: 'HEAD' })
      if (res.ok) return true
    } catch {
      // 端口尚未就绪，继续等
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  return false
}

vite.on('exit', (code) => {
  if (!stopping) {
    console.error(`[dev] Vite 退出（code=${code}）`)
    stop(code ?? 1)
  }
})

if (await waitForServer(60_000)) {
  electron = spawn(electronPath, ['.'], {
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_START_URL: origin },
  })
  electron.on('exit', (code) => stop(code ?? 0))
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(0))
} else {
  console.error(`[dev] Vite 未在 60 秒内就绪：${origin}`)
  stop(1)
}
