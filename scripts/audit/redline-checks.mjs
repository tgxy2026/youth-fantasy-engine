// 结构化检查 · 界面与交互红线 10–18（3.7.5 第四轮 + 3.9.2 第五轮）
//
// 【为什么要把这些确定性规则从人工日志升格为硬线】
//   红线 10–15 原先只写在 `legacy/audit-scan.mjs` 的人工日志里，`run.mjs` 只要不报错就会判
//   `complete` —— 导致 3.7.1（文字按钮 ghost，红线 14）与 3.7.3
//   （ProjectHub 内联 min-h-[55vh]，红线 11）两次回归都在后续专项才被捞出。
//   3.9.2 第五轮再将三项零误报边界（border-ink-800 / 非白名单 dangerouslySetInnerHTML /
//   data 层运行期 import）升格为硬线 16–18，全部预期在全仓长期为 0。
//
// 【十二条规则】
//   10. `redline.clipboard`           —— 裸 navigator.clipboard（复制应走 dialogs.tsx 的 copyText()）
//   11. `redline.raw-vh`              —— 内联 vh/vw 长度未走 foldVh() / --ui-zoom 折算
//   12. `redline.svg-css-var`         —— SVG 表现属性直接写 rgb(var(--...))（应走 style={{}}）
//   13. `redline.zindex-magic`        —— 硬编码 z-index 魔数（z-[\d / z-50 / z-100+，应走 zLayer.ts 的 Z）
//   14. `redline.ghost-text`          —— <Button variant="ghost"> 但未标 iconOnly（文字按钮应 secondary）
//   15. `redline.ime-enter`           —— 判 'Enter' 的处理器上下 25 行内未见 isComposing 守卫
//   16. `redline.border-ink-800`      —— 使用 border-ink-800（浅色主题下失真，应统一 border-ink-700）
//   17. `redline.dangerously-html`    —— 全仓禁止 dangerouslySetInnerHTML（正文已迁至 CodeMirror 6，白名单清零）
//   18. `redline.data-runtime-import` —— src/data/** 静态数据层禁止非 import type 的运行期导入
//   19. `redline.hover-only-actions`  —— hidden group-hover:flex 缺少 group-focus-within:flex（键盘不可达）
//   20. `redline.copy-unchecked`      —— void copyText(...) 后紧跟 setCopied(（未检查返回值会假报「已复制」）
//   21. `redline.global-keydown-ime`  —— 全局 window/document keydown 监听未见 isComposing / overlayScope 守卫

import fs from 'node:fs'
import path from 'node:path'
import { stripComments } from './source-text.mjs'
import { walkCode } from './dead-exports.mjs'

const COPY_SRC = 'src/components/dialogs/dialogs.tsx'
const DANGEROUS_HTML_ALLOWLIST = new Set()
const IME_WIN = 25

function lineAt(text, idx) {
  return text.slice(0, idx).split('\n').length
}

/**
 * 扫描单个文件的红线 10–18（纯逻辑，导出给单测与全仓扫描共用）。
 * @param {string} file 相对仓库根的 posix 路径
 * @param {string} text 源码全文
 */
export function scanRedlinesSource(file, text, preMasked) {
  const rel = file.replace(/\\/g, '/')
  const masked = preMasked ?? stripComments(text)
  const lines = masked.split(/\r?\n/)
  const findings = []

  // 10. 裸 navigator.clipboard
  if (rel !== COPY_SRC) {
    lines.forEach((l, i) => {
      if (/navigator\.clipboard/.test(l)) {
        findings.push({
          rule: 'redline.clipboard',
          file: rel,
          line: i + 1,
          message: `裸 navigator.clipboard（复制应走 dialogs.tsx 的 copyText()）：${l.trim().slice(0, 90)}`,
        })
      }
    })
  }

  // 11. 内联 vh/vw 未走 foldVh() / --ui-zoom 折算
  if (rel !== 'src/components/dialogs/Modal.tsx') {
    lines.forEach((l, i) => {
      if (/--ui-zoom|foldVh\(/.test(l)) return
      if (/(?:maxHeight|topOffset|maxWidth)\s*=\s*["']\s*\d+(?:\.\d+)?(?:vh|vw)\s*["']/.test(l)) return
      if (!/\b\d+(?:\.\d+)?(?:vh|vw)\b/.test(l)) return
      const def = /^\s*(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=/.exec(l)
      if (def && new RegExp(`\\$\\{${def[1]}\\}`).test(masked) && /--ui-zoom|foldVh\(/.test(masked)) return
      findings.push({
        rule: 'redline.raw-vh',
        file: rel,
        line: i + 1,
        message: `内联 vh/vw 未折算界面缩放（应走 theme.ts 的 foldVh() 或 --ui-zoom）：${l.trim().slice(0, 90)}`,
      })
    })
  }

  // 12. SVG 表现属性里的 rgb(var(--...))
  lines.forEach((l, i) => {
    if (/(?:fill|stroke|stop-color|flood-color)\s*=\s*["']\s*rgb\(var\(--/.test(l)) {
      findings.push({
        rule: 'redline.svg-css-var',
        file: rel,
        line: i + 1,
        message: `SVG 表现属性直接写 rgb(var(--...))，须改用 style={{}}：${l.trim().slice(0, 90)}`,
      })
    }
  })

  // 13. 硬编码 z-index 魔数
  lines.forEach((l, i) => {
    if (/z-\[\d/.test(l) || /\bz-(?:50|[1-9]\d{2,})\b/.test(l)) {
      findings.push({
        rule: 'redline.zindex-magic',
        file: rel,
        line: i + 1,
        message: `硬编码 z-index 魔数（应走 zLayer.ts 的 Z）：${l.trim().slice(0, 90)}`,
      })
    }
  })

  // 14. variant="ghost" 且非 iconOnly
  const ghostRe = /<Button\b[\s\S]*?>[\s\S]{0,200}?<\/Button>/g
  let gm
  while ((gm = ghostRe.exec(masked))) {
    const tag = gm[0]
    if (!/variant="ghost"/.test(tag)) continue
    if (/iconOnly/.test(tag)) continue
    findings.push({
      rule: 'redline.ghost-text',
      file: rel,
      line: lineAt(masked, gm.index),
      message: `文字按钮误用 variant="ghost"（仅 iconOnly 允许用 ghost，文字按钮应走 secondary）：${tag.replace(/\s+/g, ' ').trim().slice(0, 90)}`,
    })
  }

  // 15. 回车处理器未挡 isComposing
  lines.forEach((l, i) => {
    if (!/key\s*(?:===|!==)\s*['"]Enter['"]/.test(l)) return
    const win = lines.slice(Math.max(0, i - IME_WIN), i + IME_WIN + 1).join('\n')
    if (!/isComposing/.test(win)) {
      findings.push({
        rule: 'redline.ime-enter',
        file: rel,
        line: i + 1,
        message: `回车处理器上下 ${IME_WIN} 行内未见 isComposing 守卫（防中文输入法选字误提交）：${l.trim().slice(0, 90)}`,
      })
    }
  })

  // 16. 禁用 border-ink-800（浅色主题下会失真，统一使用 border-ink-700）
  lines.forEach((l, i) => {
    if (/\bborder-ink-800\b/.test(l)) {
      findings.push({
        rule: 'redline.border-ink-800',
        file: rel,
        line: i + 1,
        message: `禁止使用 border-ink-800（应统一使用 border-ink-700 适配浅色主题）：${l.trim().slice(0, 90)}`,
      })
    }
  })

  // 17. 全仓零容忍 dangerouslySetInnerHTML
  if (!DANGEROUS_HTML_ALLOWLIST.has(rel)) {
    lines.forEach((l, i) => {
      if (/\bdangerouslySetInnerHTML\b/.test(l)) {
        findings.push({
          rule: 'redline.dangerously-html',
          file: rel,
          line: i + 1,
          message: `全仓禁止使用 dangerouslySetInnerHTML：${l.trim().slice(0, 90)}`,
        })
      }
    })
  }

  // 18. src/data/** 静态数据层禁止非 import type 的运行期导入
  if (rel.startsWith('src/data/')) {
    lines.forEach((l, i) => {
      if (/^\s*import\s+/.test(l) && !/^\s*import\s+type\b/.test(l)) {
        findings.push({
          rule: 'redline.data-runtime-import',
          file: rel,
          line: i + 1,
          message: `src/data/** 静态数据层禁止运行期 import（仅允许 import type）：${l.trim().slice(0, 90)}`,
        })
      }
    })
  }

  // 19. hidden group-hover:flex 缺少 group-focus-within:flex（键盘聚焦无法显示操作按钮）
  lines.forEach((l, i) => {
    if (/\bhidden\s+group-hover:flex\b/.test(l) && !/\bgroup-focus-within:flex\b/.test(l)) {
      findings.push({
        rule: 'redline.hover-only-actions',
        file: rel,
        line: i + 1,
        message: `hidden group-hover:flex 须配 group-focus-within:flex，避免键盘聚焦无法操作：${l.trim().slice(0, 90)}`,
      })
    }
  })

  // 20. void copyText(...) 后紧跟 setCopied(（未检查返回值会假报「已复制」）
  lines.forEach((l, i) => {
    if (!/\bvoid\s+copyText\s*\(/.test(l)) return
    const win = lines.slice(i, Math.min(lines.length, i + 5)).join('\n')
    if (/\bsetCopied\s*\(/.test(win)) {
      findings.push({
        rule: 'redline.copy-unchecked',
        file: rel,
        line: i + 1,
        message: `void copyText(...) 未检查返回值即更新 setCopied，失败会假报「已复制」：${l.trim().slice(0, 90)}`,
      })
    }
  })

  // 21. 全局 window/document keydown 监听未见 isComposing 守卫（前 45 行）
  lines.forEach((l, i) => {
    if (!/\b(?:window|document)\.addEventListener\s*\(\s*['"]keydown['"]/.test(l)) return
    const win = lines.slice(Math.max(0, i - 45), i + 1).join('\n')
    if (!/isComposing|overlayScope|useSaveHotkey/.test(win)) {
      findings.push({
        rule: 'redline.global-keydown-ime',
        file: rel,
        line: i + 1,
        message: `全局 keydown 监听前 45 行内未见 isComposing 守卫（防输入法组合期误抢键）：${l.trim().slice(0, 90)}`,
      })
    }
  })

  return findings
}

/** 全仓扫描红线 10–21 */
export function scanRedlines(root, opts = {}) {
  const findings = []
  if (opts.snapshot?.files) {
    for (const entry of opts.snapshot.files) {
      findings.push(...scanRedlinesSource(entry.rel, entry.text, entry.masked))
    }
    return { files: opts.snapshot.files.length, findings, stats: { findings: findings.length } }
  }
  const files = walkCode(path.join(root, 'src'))
  for (const abs of files) {
    const rel = path.relative(root, abs).replace(/\\/g, '/')
    let text = ''
    try { text = fs.readFileSync(abs, 'utf8') } catch { continue }
    findings.push(...scanRedlinesSource(rel, text))
  }
  return { files: files.length, findings, stats: { findings: findings.length } }
}
