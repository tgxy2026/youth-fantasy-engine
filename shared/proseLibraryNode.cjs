// ============ 描写素材库 · Node 专用工具（路径安全 / 哈希指纹）============
//
// 渲染侧直接 import shared/proseLibrary.mjs；为避免 Vite 构建时外置 node:path / node:crypto，
// 涉及 Node 内置模块的工具统一放在本文件，仅供主进程 / 存储层 / 单测使用。
'use strict'

const path = require('node:path')
const crypto = require('node:crypto')

function normalizeText(s) {
  return String(s == null ? '' : s).replace(/\r\n?/g, '\n')
}

function fingerprint(text) {
  const s = normalizeText(text).replace(/\s+/g, ' ').trim()
  return crypto.createHash('sha256').update(s).digest('hex').slice(0, 16)
}

/** 把相对路径解析到 root 内；越界 / 绝对路径 / `..` 一律返回 null */
function resolveInsideDir(root, rel) {
  if (typeof root !== 'string' || !root.trim()) return null
  if (typeof rel !== 'string') return null
  const clean = rel.replace(/\\/g, '/').trim()
  if (!clean || clean.includes('\u0000')) return null
  if (clean.startsWith('/') || /^[A-Za-z]:/.test(clean)) return null
  if (clean.split('/').some(seg => seg === '..')) return null
  const normRoot = path.resolve(root)
  const abs = path.resolve(normRoot, clean)
  const back = path.relative(normRoot, abs)
  if (!back || back.startsWith('..') || path.isAbsolute(back)) return null
  return abs
}

function normForCompare(p) {
  const resolved = path.resolve(String(p || ''))
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/** 目标目录是否落在任一禁区（源码仓库 / 引擎数据目录 / 作品目录）之内 */
function checkDirAllowed(dir, forbiddenRoots) {
  if (typeof dir !== 'string' || !dir.trim()) return { ok: false, error: '未选择素材库目录' }
  if (!path.isAbsolute(dir)) return { ok: false, error: '素材库目录必须是绝对路径' }
  const target = normForCompare(dir)
  for (const root of forbiddenRoots || []) {
    if (!root) continue
    const r = normForCompare(root)
    if (!r) continue
    const rel = path.relative(r, target)
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
      return { ok: false, error: '不能把素材库放在引擎源码仓库、引擎数据目录或作品数据目录之内' }
    }
  }
  return { ok: true }
}

module.exports = {
  fingerprint,
  resolveInsideDir,
  checkDirAllowed,
}
