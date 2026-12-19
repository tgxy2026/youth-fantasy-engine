'use strict'
/**
 * 正文编辑器探针适配（CodeMirror 6 · 3.9.2 起）
 *
 * 正文早已不是 `<textarea placeholder="开始写作…">`，而是 CM6 contenteditable；
 * `CodeMirrorProseEditor` 在 contentDOM 上定义了兼容属性 `value` / `setSelectionRange`
 * 专供实机探针读取与写入（见源码内 domCompatKeys）。
 * 这里提供与 Playwright Locator 同形的 waitFor / fill / inputValue / count / click，
 * 避免各探针继续按旧 placeholder 找元素而稳定超时（2026-12-17 Phase F 实测暴露）。
 */
const EDITOR_SELECTOR = '.cm-content[aria-label="正文编辑区"]'

function editor(page) {
  const locator = page.locator(EDITOR_SELECTOR)
  return {
    locator,
    waitFor: (options) => locator.waitFor(options),
    // 写完后等一帧/一小段：让 React 提交草稿 state，后续 Ctrl+S 热键闭包才看得到新草稿（真实输入也有这段时间）
    fill: async (value) => { await locator.evaluate((el, v) => { el.focus(); el.value = v }, value); await page.waitForTimeout(70) },
    inputValue: () => locator.evaluate((el) => el.value),
    evaluate: (...args) => locator.evaluate(...args),
    click: (...args) => locator.click(...args),
    isVisible: (...args) => locator.isVisible(...args),
    count: (...args) => locator.count(...args),
  }
}

module.exports = { EDITOR_SELECTOR, editor }
