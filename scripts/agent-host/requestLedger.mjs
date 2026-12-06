// ============ Agent 宿主 · 请求账本（3.8.4 · C2/F5 从 core.mjs 拆出）============
//
// 同一个 requestId 的幂等：pending / success / failed / unknown。
// 不自动清除账本：遗忘一次已完成或结果不明的写入会让同一 ID 再次执行。
'use strict'

import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { readJson, writeAtomicSync } from './hostConfig.mjs'

export const CALL_TIMEOUT_MS = 45_000

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function requestDigest(meta) {
  return createHash('sha256').update(canonicalJson({ tool: meta.tool || '', projectId: meta.projectId || '', args: meta.args ?? null })).digest('hex')
}

export function createLedger(file) {
  let state = readJson(file)
  if (!state && !fs.existsSync(file)) {
    state = { version: 1, requests: {} }
  }
  if (!state || typeof state !== 'object' || !state.requests || typeof state.requests !== 'object' || Array.isArray(state.requests)) {
    throw new Error('Agent 请求账本无法读取或格式损坏；为避免重复写入，已拒绝启动，请保留账本并排查。')
  }
  state.requests = Object.assign(Object.create(null), state.requests)
  // 不自动清除账本：遗忘一次已完成或结果不明的写入会让同一 ID 再次执行。
  const save = () => {
    writeAtomicSync(file, JSON.stringify({ version: 1, requests: state.requests }, null, 2) + '\n')
  }
  const expire = rec => {
    if (rec && rec.state === 'pending' && Date.now() - (rec.updatedAt || 0) >= CALL_TIMEOUT_MS) {
      rec.state = 'unknown'
      rec.code = 'OUTCOME_UNKNOWN'
      rec.error = '请求超时或宿主重启，无法确认是否已写入。'
      rec.updatedAt = Date.now()
      save()
    }
    return rec
  }
  return {
    get(requestId) { return expire(state.requests[requestId]) || null },
    list() { return Object.values(state.requests).map(expire) },
    begin(requestId, meta) {
      const digest = requestDigest(meta)
      const prev = state.requests[requestId]
      if (prev) {
        // 旧版记录没有摘要，无法证明参数相同，必须人工核对。
        if (!prev.digest) return { kind: 'unknown', record: prev }
        if (prev.digest !== digest) return { kind: 'conflict', record: prev }
        if (prev.state === 'success') return { kind: 'replay', record: prev }
        if (prev.state === 'unknown') return { kind: 'unknown', record: prev }
        if (prev.state === 'pending') {
          expire(prev)
          return { kind: prev.state === 'unknown' ? 'unknown' : 'in-flight', record: prev }
        }
        // 仅确定未写入的 failed 允许重试。
      }
      const now = Date.now()
      state.requests[requestId] = {
        requestId, tool: String(meta.tool || ''), projectId: String(meta.args?.projectId || meta.projectId || ''),
        sessionId: String(meta.sessionId || ''), digest, state: 'pending', createdAt: now, updatedAt: now,
      }
      save()
      return { kind: 'started' }
    },
    finish(requestId, result) {
      const rec = state.requests[requestId]
      if (!rec) return
      const unknown = !result || result.ok === false && (
        result.code === 'SAVE_FAILED' || result.code === 'OUTCOME_UNKNOWN' || result.code === 'INTERNAL'
      )
      rec.state = result && result.ok === true ? 'success' : unknown ? 'unknown' : 'failed'
      rec.code = result && result.ok === false ? result.code : undefined
      rec.error = result && result.ok === false ? result.error : undefined
      rec.result = result && result.ok === true ? truncate(result.value) : undefined
      rec.updatedAt = Date.now()
      save()
    },
    markUnknown(requestId, error) {
      const rec = state.requests[requestId]
      if (!rec) return
      rec.state = 'unknown'
      rec.code = 'OUTCOME_UNKNOWN'
      rec.error = String(error || '结果不明')
      rec.updatedAt = Date.now()
      save()
    },
  }
}

/** 账本里只留精简后的返回值：正文不进账本（主数据才是真源） */
function truncate(value) {
  try {
    const text = JSON.stringify(value)
    if (text && text.length > 4000) return { truncated: true, note: '返回值过大已截断，请以引擎内数据为准' }
    return JSON.parse(text)
  } catch { return undefined }
}
