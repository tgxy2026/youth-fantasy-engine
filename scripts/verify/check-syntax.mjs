#!/usr/bin/env node
// 对 server / scripts / electron 下的 Node 脚本做语法检查。
// src 与 tests 由 tsc + ESLint 覆盖；这里补的是 ESLint 暂未纳入的 .mjs/.cjs/.js。
import { readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DIRS = ['server', 'scripts', 'electron']
const ROOT_FILES = ['eslint.config.js', 'postcss.config.js']
const EXT = new Set(['.mjs', '.cjs', '.js'])
const SKIP = new Set(['node_modules', 'dist', 'release', '.workbuddy', '.git', 'tests'])

const files = []
function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) walk(full)
    else if (EXT.has(path.extname(name))) files.push(full)
  }
}
for (const dir of DIRS) walk(path.join(ROOT, dir))
for (const name of ROOT_FILES) files.push(path.join(ROOT, name))

let failed = 0
for (const file of files.sort()) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  if (result.status !== 0) {
    failed++
    console.error(`FAIL ${path.relative(ROOT, file)}`)
    console.error((result.stderr || result.stdout || '').trim())
  }
}

console.log(`check:syntax: ${files.length} files, ${failed} failed`)
process.exit(failed ? 1 : 0)
