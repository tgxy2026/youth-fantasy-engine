#!/usr/bin/env node
/**
 * 统一发版编排脚本（3.8.0 · Phase 1 收口）
 *
 * 整合全流程：
 *   1. verify       — typecheck + lint + test
 *   2. desktop      — npm run build:desktop（NSIS 安装包 + 主 exe 元数据校验）
 *   3. portable     — npm run build:portable-pkg（Windows / macOS-Linux 双便携 zip）
 *   4. manifest     — release-version-manifest.mjs + version-manifest-check.mjs
 *   5. deploy-www   — bash server/deploy.sh www（YFE_SKIP_BUILD=1 保留 version.json）
 *   6. push         — 双端（gitee / github）推送 main 与 tag v<version>
 *                      GitHub 远端名可用 YFE_GITHUB_REMOTE 覆盖，默认 github
 *   7. gitee-assets — Node 原生 fetch + FormData UTF-8 中文附件上传 + 保留近三版配额清理
 *   8. github-assets— uploads.github.com ASCII 英文附件上传
 *
 * 默认仅演练（--dry-run）；必须显式传 --execute 才真实执行。
 *
 * 用法：
 *   node scripts/release.mjs                         # 演练模式，打印将执行的步骤与产物路径
 *   node scripts/release.mjs --execute               # 执行全部步骤
 *   node scripts/release.mjs --execute --from deploy-www --to github-assets
 *   node scripts/release.mjs --execute --only gitee-assets
 *
 * 环境变量：
 *   GITEE_TOKEN / GITHUB_TOKEN   — 双端 Release API 令牌（上传附件步骤必填）
 *   GITEE_OWNER / GITEE_REPO     — 默认 tgxy2026 / youth-fantasy-engine
 *   GITHUB_OWNER / GITHUB_REPO   — 默认 tgxy2026 / youth-fantasy-engine
 *   YFE_STEAMTOOLS_CA            — 可选，GitHub 走 SteamTools 代理时的 CA pem 路径
 *   YFE_KEEP_RELEASES            — Gitee 附件保留版本数，默认 3
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const VERSION = pkg.version
const TAG = `v${VERSION}`
const TITLE = `青春幻想引擎 ${VERSION}`

function readReleaseBody() {
  const parts = String(VERSION || '').split('.')
  if (parts.length >= 2) {
    const dir = path.join(ROOT, 'docs', '归档', `${parts[0]}.${parts[1]}`)
    try {
      const files = fs.readdirSync(dir)
        .filter((f) => f.startsWith(`${VERSION}-更新说明`) && f.endsWith('.md'))
        .sort()
        .reverse()
      if (files.length) return fs.readFileSync(path.join(dir, files[0]), 'utf8').trim()
    } catch { /* 缺失归档说明时回退标题 */ }
  }
  return TITLE
}

const STEPS = [
  'verify',
  'desktop',
  'portable',
  'manifest',
  'deploy-www',
  'push',
  'gitee-assets',
  'github-assets',
]

function parseArgs(argv) {
  const opts = { execute: false, only: '', from: '', to: '' }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--execute') opts.execute = true
    else if (a === '--dry-run') opts.execute = false
    else if (a === '--only') opts.only = argv[++i] || ''
    else if (a === '--from') opts.from = argv[++i] || ''
    else if (a === '--to') opts.to = argv[++i] || ''
    else if (a === '-h' || a === '--help') {
      console.log(`用法: node scripts/release.mjs [--execute] [--only <step>] [--from <step>] [--to <step>]\n步骤: ${STEPS.join(' -> ')}`)
      process.exit(0)
    }
  }
  return opts
}

function selectSteps(opts) {
  if (opts.only) {
    if (!STEPS.includes(opts.only)) throw new Error(`未知步骤: ${opts.only}`)
    return [opts.only]
  }
  const start = opts.from ? STEPS.indexOf(opts.from) : 0
  const end = opts.to ? STEPS.indexOf(opts.to) : STEPS.length - 1
  if (start < 0) throw new Error(`未知起始步骤: ${opts.from}`)
  if (end < 0 || end < start) throw new Error(`无效结束步骤: ${opts.to}`)
  return STEPS.slice(start, end + 1)
}

function runCmd(cmd, args, extraEnv = {}) {
  const isWin = process.platform === 'win32'
  const actualCmd = isWin && cmd === 'npm' ? 'npm.cmd' : cmd
  const r = spawnSync(actualCmd, args, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: isWin && actualCmd.endsWith('.cmd'),
    env: { ...process.env, ...extraEnv },
  })
  if (r.status !== 0) {
    throw new Error(`命令失败 (${r.status ?? 1}): ${actualCmd} ${args.join(' ')}`)
  }
}

function artifactPaths() {
  const rel = path.join(ROOT, 'release')
  return [
    {
      file: path.join(rel, '桌面安装版', `青春幻想引擎-Setup-${VERSION}.exe`),
      giteeName: `青春幻想引擎-Setup-${VERSION}.exe`,
      githubName: `YouthFantasyEngine-Setup-${VERSION}.exe`,
      contentType: 'application/vnd.microsoft.portable-executable',
    },
    {
      file: path.join(rel, `青春幻想引擎-便携版-${VERSION}-Windows.zip`),
      giteeName: `青春幻想引擎-便携版-${VERSION}-Windows.zip`,
      githubName: `YouthFantasyEngine-portable-${VERSION}-Windows.zip`,
      contentType: 'application/zip',
    },
    {
      file: path.join(rel, `青春幻想引擎-便携版-${VERSION}-macOS-Linux.zip`),
      giteeName: `青春幻想引擎-便携版-${VERSION}-macOS-Linux.zip`,
      githubName: `YouthFantasyEngine-portable-${VERSION}-macOS-Linux.zip`,
      contentType: 'application/zip',
    },
  ]
}

async function giteeRequest(endpoint, init = {}) {
  const token = process.env.GITEE_TOKEN
  if (!token) throw new Error('缺少环境变量 GITEE_TOKEN')
  const sep = endpoint.includes('?') ? '&' : '?'
  const url = `https://gitee.com/api/v5${endpoint}${sep}access_token=${encodeURIComponent(token)}`
  const res = await fetch(url, init)
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`Gitee API ${res.status} ${endpoint}: ${body.slice(0, 300)}`)
  }
  return res.status === 204 ? null : res.json()
}

async function uploadGiteeAssets() {
  const owner = process.env.GITEE_OWNER || 'tgxy2026'
  const repo = process.env.GITEE_REPO || 'youth-fantasy-engine'
  const keepCount = Math.max(1, Number(process.env.YFE_KEEP_RELEASES || 3))
  const releases = await giteeRequest(`/repos/${owner}/${repo}/releases?per_page=30`)

  // 按「保留最近 N 个版本」清理更早版本的附件（不动 tag 与说明）
  const sorted = [...releases].sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
  for (const oldRel of sorted.slice(keepCount)) {
    if (oldRel.tag_name === TAG) continue
    const files = await giteeRequest(`/repos/${owner}/${repo}/releases/${oldRel.id}/attach_files`)
    for (const f of files) {
      console.log(`[gitee] 清理旧版附件 ${oldRel.tag_name}/${f.name}`)
      await giteeRequest(`/repos/${owner}/${repo}/releases/${oldRel.id}/attach_files/${f.id}`, { method: 'DELETE' })
    }
  }

  const body = readReleaseBody()
  let target = releases.find((r) => r.tag_name === TAG)
  if (!target) {
    target = await giteeRequest(`/repos/${owner}/${repo}/releases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag_name: TAG, name: TITLE, body, target_commitish: 'main' }),
    })
  } else if (target.body !== body) {
    target = await giteeRequest(`/repos/${owner}/${repo}/releases/${target.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag_name: TAG, name: TITLE, body }),
    })
  }

  const existing = await giteeRequest(`/repos/${owner}/${repo}/releases/${target.id}/attach_files`)
  for (const item of artifactPaths()) {
    if (!fs.existsSync(item.file)) throw new Error(`缺少产物: ${item.file}`)
    const dup = existing.find((e) => e.name === item.giteeName)
    if (dup) {
      await giteeRequest(`/repos/${owner}/${repo}/releases/${target.id}/attach_files/${dup.id}`, { method: 'DELETE' })
    }
    const buf = fs.readFileSync(item.file)
    const form = new FormData()
    form.append('file', new Blob([buf], { type: item.contentType }), item.giteeName)
    console.log(`[gitee] 上传 UTF-8 附件: ${item.giteeName} (${buf.length} B)`)
    await giteeRequest(`/repos/${owner}/${repo}/releases/${target.id}/attach_files`, {
      method: 'POST',
      body: form,
    })
  }
}

async function githubRequest(url, init = {}) {
  const token = process.env.GITHUB_TOKEN
  if (!token) throw new Error('缺少环境变量 GITHUB_TOKEN')
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init.headers || {}),
    },
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`GitHub API ${res.status} ${url}: ${body.slice(0, 300)}`)
  }
  return res.status === 204 ? null : res.json()
}

async function uploadGithubAssets() {
  const owner = process.env.GITHUB_OWNER || 'tgxy2026'
  const repo = process.env.GITHUB_REPO || 'youth-fantasy-engine'
  const apiBase = `https://api.github.com/repos/${owner}/${repo}/releases`
  const body = readReleaseBody()
  let release
  try {
    release = await githubRequest(`${apiBase}/tags/${encodeURIComponent(TAG)}`)
    if (release.body !== body) {
      release = await githubRequest(`${apiBase}/${release.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tag_name: TAG, name: TITLE, body }),
      })
    }
  } catch {
    release = await githubRequest(apiBase, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag_name: TAG, name: TITLE, body, target_commitish: 'main' }),
    })
  }

  const assets = release.assets || []
  for (const item of artifactPaths()) {
    if (!fs.existsSync(item.file)) throw new Error(`缺少产物: ${item.file}`)
    const dup = assets.find((a) => a.name === item.githubName)
    if (dup) {
      await githubRequest(`https://api.github.com/repos/${owner}/${repo}/releases/assets/${dup.id}`, { method: 'DELETE' })
    }
    const buf = fs.readFileSync(item.file)
    const uploadUrl = `https://uploads.github.com/repos/${owner}/${repo}/releases/${release.id}/assets?name=${encodeURIComponent(item.githubName)}`
    console.log(`[github] 上传 ASCII 附件: ${item.githubName} (${buf.length} B)`)
    await githubRequest(uploadUrl, {
      method: 'POST',
      headers: {
        'Content-Type': item.contentType,
        'Content-Length': String(buf.length),
      },
      body: buf,
    })
  }
}

async function runStep(step) {
  switch (step) {
    case 'verify':
      runCmd('npm', ['run', 'verify'])
      break
    case 'desktop':
      runCmd('npm', ['run', 'build:desktop'])
      break
    case 'portable':
      runCmd('npm', ['run', 'build:portable-pkg'])
      break
    case 'manifest':
      runCmd(process.execPath, ['scripts/release-version-manifest.mjs'])
      runCmd(process.execPath, ['scripts/verify/version-manifest-check.mjs'])
      break
    case 'deploy-www':
      runCmd('bash', ['server/deploy.sh', 'www'], { YFE_SKIP_BUILD: '1' })
      break
    case 'push': {
      const githubRemote = process.env.YFE_GITHUB_REMOTE || 'github'
      runCmd('git', ['push', 'gitee', 'main', TAG])
      const explicitCa = process.env.YFE_STEAMTOOLS_CA || ''
      if (explicitCa) {
        if (!fs.existsSync(explicitCa)) {
          throw new Error(`YFE_STEAMTOOLS_CA 指定的 CA 文件不存在: ${explicitCa}`)
        }
        runCmd('git', ['-c', 'http.sslBackend=openssl', '-c', `http.sslCAInfo=${explicitCa}`, 'push', githubRemote, 'main', TAG])
        break
      }
      // 默认优先走系统 TLS 根证书；仅在证书校验失败且本机存在 SteamTools CA 时自动回退重试一次，
      // 避免未开启 SteamTools 代理时用单个自签 CA 覆盖系统根证书而报 local issuer certificate (20)。
      const first = spawnSync('git', ['push', githubRemote, 'main', TAG], {
        cwd: ROOT,
        encoding: 'utf8',
        env: process.env,
      })
      if (first.stdout) process.stdout.write(first.stdout)
      if (first.stderr) process.stderr.write(first.stderr)
      if (first.status === 0) break
      const errText = `${first.stdout || ''}\n${first.stderr || ''}`
      const defaultCa = path.join(os.homedir(), '.workbuddy', 'steamtools-ca.pem')
      if (/SSL certificate|local issuer certificate|self[- ]signed/i.test(errText) && fs.existsSync(defaultCa)) {
        console.warn(`[release] 系统 TLS 推送 GitHub 证书校验失败，回退使用 ${defaultCa} 重试一次`)
        runCmd('git', ['-c', 'http.sslBackend=openssl', '-c', `http.sslCAInfo=${defaultCa}`, 'push', githubRemote, 'main', TAG])
        break
      }
      throw new Error(`命令失败 (${first.status ?? 1}): git push ${githubRemote} main ${TAG}`)
    }
    case 'gitee-assets':
      await uploadGiteeAssets()
      break
    case 'github-assets':
      await uploadGithubAssets()
      break
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const selected = selectSteps(opts)
  console.log(`[release] 版本: ${VERSION} (${TAG}) · 模式: ${opts.execute ? 'EXECUTE' : 'DRY-RUN'}`)
  console.log(`[release] 计划步骤: ${selected.join(' -> ')}`)
  if (!opts.execute) {
    for (const item of artifactPaths()) {
      console.log(`  - ${path.relative(ROOT, item.file)} | Gitee=${item.giteeName} | GitHub=${item.githubName}`)
    }
    console.log('[release] 演练结束。若要真实执行，请附加 --execute 参数。')
    return
  }
  for (const step of selected) {
    console.log(`\n==> [release] 执行步骤: ${step}`)
    await runStep(step)
  }
  console.log(`\n[release] 全部选定步骤执行完成 (${VERSION})`)
}

main().catch((err) => {
  console.error('[release] 失败:', err?.message || err)
  process.exit(1)
})
