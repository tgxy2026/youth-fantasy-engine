// ============ 3.3.2 · 桌面端同步整链自检（`--desktop-sync-selftest`） ============
//
// 【为什么需要它】3.3.2 的验收项里有两条一直卡着：
//   ① 2.2–2.5「云 → 桌面 → 改 → 云」整链；
//   ② 4.x 冲突三选一的界面闭环。
// 卡的原因不是功能没写，而是**自动化工具只能控制 Chrome，控制不到 Electron 窗口** ——
// 于是桌面包里"点一个按钮"这件事以前只能靠人工。
//
// 【做法】主进程本来就是那个窗口的宿主：`webContents.executeJavaScript()` 可以把脚本注入
// **真实渲染层**（与用户看到的同一份 React 应用、同一份 IndexedDB、同一条 IPC 链路），
// 再配合主进程侧用令牌直连服务端做断言（云端 revision 是多少，只能从服务器读才可信）。
// 于是整条链路可以在一个进程里跑完，跑完即退，输出机器可读的结果行。
//
// 【为什么不写"测试专用后门"】注入的脚本只做三件事：读 `document.body.innerText`、
// 派发 `click`、给 textarea 设值并派发 `input`。它不 import 任何应用模块、不调用任何
// 应用内部函数 —— 走的全是用户点击会走的同一条路。这一点很重要：项目里已经有过
// "补丁打在死代码上、单测全绿而线上无变化"的教训（3.3.2 L7），
// 所以判据必须落在"界面上真的出现了/云端真的变了"，而不是"某个函数返回了 true"。
//
// 🔴 只在显式传 `--desktop-sync-selftest=<服务器地址>` 时生效；正常启动完全不经过本模块。
// 🔴 断言必须自证前提：任何一个环节没出现预期元素，就报 FAIL 并 dump 当时的界面文本，
//    绝不"没找到就当通过"。
'use strict'

const fs = require('fs')
const path = require('path')

/**
 * 注入到渲染层的工具函数。
 *
 * 刻意用「找可点击元素 + 按文案匹配」而不是 CSS 类名：类名会随样式重构变，
 * 而按钮上的中文文案是产品语言的一部分，改它本来就是一次可见的改动。
 */
const PRELUDE = `
const norm = (s) => (s || '').replace(/\\s+/g, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bodyText = () => document.body ? document.body.innerText : '';
const clickable = () => Array.from(document.querySelectorAll('button,a,[role="button"],[role="tab"],li,label'));
const findText = (t) => clickable().find((e) => norm(e.textContent).includes(norm(t))) || null;
const waitFor = async (fn, ms) => {
  const t0 = Date.now();
  while (Date.now() - t0 < (ms || 15000)) {
    let v = null;
    try { v = fn() } catch (e) { v = null }
    if (v) return v;
    await sleep(120);
  }
  return null;
};
const waitText = (t, ms) => waitFor(() => (norm(bodyText()).includes(norm(t)) ? true : null), ms);
const clickText = (t) => { const e = findText(t); if (!e) return false; e.scrollIntoView({ block: 'center' }); e.click(); return true; };
const clickAny = (list) => { for (const t of list) { if (clickText(t)) return t } return null; };
/** 关闭最上层的弹窗（Modal 的关闭键统一带 aria-label="关闭"） */
const closeModal = () => {
  const btns = Array.from(document.querySelectorAll('button[aria-label="关闭"],button[title="关闭"]'));
  const last = btns[btns.length - 1];
  if (!last) return false;
  last.click();
  return true;
};
/**
 * 给 textarea 设值。
 * 🔴 必须走原型上的 value setter：React 会在 input 事件里读 e.target.value，
 *    直接 el.value = x 时 React 自己的值跟踪器认为"没变"，onChange 不会触发 ——
 *    界面看着有新字，应用状态里还是旧的（典型的"改了但没生效"）。
 */
const setTextarea = (selector, value) => {
  const el = document.querySelector(selector);
  if (!el) return false;
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  el.focus();
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
};
const clickSelector = (sel) => { const e = document.querySelector(sel); if (!e) return false; e.click(); return true; };
/**
 * 关掉"不请自来"的弹窗（备份提醒等）。
 * 🔴 3.3.2 自检踩到：备份提醒（7 天未导出）会在流程中途弹出并压在最上层，
 *    此时 DOM 级的 click() 依然能触发下层按钮，但**二次确认框的按钮**会因为不在最上层而点不到，
 *    表现为"点了没反应、也没有报错"。每个关键动作前先清一遍现场。
 */
const dismissStrays = () => {
  let n = 0;
  for (const t of ['稍后再说', '以后再说', '知道了']) {
    const e = clickable().find((x) => norm(x.textContent) === norm(t));
    if (e) { e.click(); n++; }
  }
  return n;
};
/**
 * 严格点击：先做命中测试，再派发点击，并把"被谁挡住"如实带回来。
 * 与 clickText 的区别是**不假装成功** —— 被遮挡时调用方能看到 blocked 与挡住它的元素。
 */
const clickStrict = (t) => {
  const el = findText(t);
  if (!el) return { ok: false, why: '找不到「' + t + '」' };
  el.scrollIntoView({ block: 'center' });
  const b = el.getBoundingClientRect();
  const cx = b.left + b.width / 2, cy = b.top + b.height / 2;
  const top = document.elementFromPoint(cx, cy);
  const blocked = !top || !(top === el || el.contains(top));
  el.click();
  return {
    ok: true, blocked,
    by: blocked ? (top ? top.tagName + ' ' + String(top.className || '').slice(0, 40) : 'null') : '',
    // 诊断：到底是什么元素、有没有被禁用（禁用按钮的 click() 是**静默无效**的）
    tag: el.tagName, cls: String(el.className || '').slice(0, 60),
    disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true',
    text: norm(el.textContent).slice(0, 24),
  };
};
`;
/** 把当前界面快照写到磁盘：断言失败时唯一的现场证据 */
function dumpDom(dir, label, payload) {
  try {
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `${label}.txt`)
    const lines = []
    if (payload && payload.text) lines.push('=== 界面文本 ===', payload.text, '')
    if (payload && payload.buttons) lines.push('=== 可点元素（文案 / aria-label / title） ===', ...payload.buttons, '')
    if (payload && payload.error) lines.push('=== 错误 ===', String(payload.error))
    fs.writeFileSync(file, lines.join('\n'), 'utf-8')
    return file
  } catch {
    return ''
  }
}

// 3.8.4 批 16：云端客户端 / 自检用例分组拆到同目录子模块（入口导出保持不变）
const { makeCloud, apiLogin, apiRegister } = require('./syncSelftestCloud.cjs')
const { registerSyncStepsCore } = require('./syncSelftestStepsCore.cjs')
const { registerSyncStepsConflict } = require('./syncSelftestStepsConflict.cjs')

/**
 * 跑一遍整链。
 *
 * @param {object} o
 * @param {import('electron').BrowserWindow} o.win 主窗口（已开始加载）
 * @param {string} o.baseUrl 服务器根地址，如 http://localhost:8323
 * @param {{name:string,password:string}} o.account 测试账号
 * @param {(x:object)=>Promise<object>} o.login 主进程里的 `runDesktopLogin`
 * @param {() => string} o.getToken 读当前令牌（空串=未登录）
 * @param {(s:string)=>void} [o.log] 输出一行
 * @param {string} [o.dumpDir] DOM 快照目录
 * @param {number} [o.stepTimeout] 单步超时（毫秒）
 */
async function runSyncSelftest(o) {
  const { win, baseUrl, account, login, loginPassword, getToken, hasTray, showFromTray } = o
  const log = o.log || ((s) => console.log(s))
  const dumpDir = o.dumpDir || path.join(process.cwd(), '.workbuddy', 'tmp', 'selftest')
  const stepTimeout = o.stepTimeout || 90_000
  const cloud = makeCloud(baseUrl, getToken)

  /**
   * 🔴 PRELUDE 是模板字符串，里面**不能出现反引号** —— 一个反引号就会把整段截断，
   *    注入到渲染层后变成语法错误（2026-10-31 真机崩过：主进程弹 "A JavaScript error occurred"，
   *    屏幕上是一大段注入源码，看不出真正原因）。这里在注入前先自证一次。
   */
  if (PRELUDE.indexOf(String.fromCharCode(96)) >= 0) {
    throw new Error('注入脚本里出现了反引号（会截断模板字符串）')
  }

  /** 在渲染层里跑一段脚本；PRELUDE 每次都注入（页面可能被应用自己 reload 过） */
  const js = (code) => {
    const src = `(async () => {${PRELUDE}\n${code}\n})()`
    /**
     * 🔴 注入前先验一遍语法。注入脚本是模板字符串拼出来的，一个多余的反引号 /
     *    被外层吃掉的转义就会让它在渲染层变成语法错误，而 Electron 只回一句
     *    "Script failed to execute, this normally means an error was thrown" —— 完全看不出原因
     *    （2026-10-31 为此排查了三轮）。在这里提前炸，报错能直接指到问题。
     */
    try {
      // eslint-disable-next-line no-new-func
      new Function(`return ${src}`)
    } catch (e) {
      throw new Error('注入脚本语法错误：' + (e && e.message ? e.message : e))
    }
    return win.webContents.executeJavaScript(src, true)
  }

  /** 等页面导航完成（应用自己点"重新载入界面"后，注入脚本会撞上导航中途） */
  const waitReady = async () => {
    for (let i = 0; i < 50; i++) {
      try {
        const st = await win.webContents.executeJavaScript('document.readyState')
        if (st === 'complete') { await new Promise((r) => setTimeout(r, 700)); return true }
      } catch { /* 导航中执行会抛，忽略后重试 */ }
      await new Promise((r) => setTimeout(r, 300))
    }
    return false
  }

  /**
   * 重载渲染层并等它重新加载完。
   *
   * 【为什么必须做】本自检是在**页面已经挂载之后**由主进程代劳登录的（回环 + PKCE），
   * 而界面上的「云端账号 / 云端同步」状态是组件挂载时读一次的快照 ——
   * 于是主进程里令牌已经落盘，侧边栏却还写着"未登录"，同步面板也跟着报未登录（已实机踩到）。
   * 真实用户是**在界面里点登录**的，那条路径自己会刷新状态，所以这不是产品缺陷，
   * 是「绕过界面登录」带来的时序差；重载一次让界面重新读一遍令牌即可对齐真实场景。
   */
  const reloadRenderer = () => new Promise((resolve) => {
    const done = () => setTimeout(resolve, 800)
    win.webContents.once('did-finish-load', done)
    win.webContents.reload()
  })

  /** 取界面现场（文本 + 可点元素清单），失败时用 */
  const snapshot = async () => {
    try {
      return await js(`
        return {
          text: bodyText().slice(0, 4000),
          buttons: clickable().map((e) => norm(e.textContent).slice(0, 40) + ' | ' + (e.getAttribute('aria-label') || '') + ' | ' + (e.getAttribute('title') || '')).slice(0, 200),
        };
      `)
    } catch (e) {
      return { text: '', buttons: [], error: e && e.message ? e.message : e }
    }
  }

  const results = []
  const withTimeout = (p, ms, label) => Promise.race([
    p,
    new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} 超时（${Math.round(ms / 1000)}s）`)), ms)),
  ])

  /**
   * 跑一步。失败即停：后面的步骤都建立在前一步的状态上，
   * 硬撑着往下跑只会产出一串误导性的红。
   */
  const steps = []
  /** 跨步骤传递的现场信息（比如"刚下载的副本叫什么名字""这一步改了什么"） */
  const ctx = {}
  /** 登记一步；`ms` 可单独覆盖这一步的超时（等待自动同步的步骤需要更久） */
  const step = (name, fn, ms) => steps.push({ name, fn, ms })

  // ---------------- 步骤定义 ----------------
  /** 3.8.4 批 16：用例按流程分组登记（步骤 01–13 / 14–22），执行与本文件其余逻辑不变 */
  const deps = { step, ctx, js, waitReady, reloadRenderer, cloud, baseUrl, account, loginPassword, getToken, win, hasTray, showFromTray, log }
  registerSyncStepsCore(deps)
  registerSyncStepsConflict(deps)

  // ---------------- 执行 ----------------

  const t0 = Date.now()
  log(`[sync-selftest] 目标 ${baseUrl}，账号 ${account.name}，单步上限 ${Math.round(stepTimeout / 1000)}s`)
  for (const s of steps) {
    const started = Date.now()
    try {
      const detail = await withTimeout(s.fn(), s.ms || stepTimeout, s.name)
      const ms = Date.now() - started
      results.push({ name: s.name, ok: true, detail: detail || '', ms })
      log(`SYNC_STEP_OK ${s.name} (${ms}ms)${detail ? ' :: ' + detail : ''}`)
    } catch (err) {
      const ms = Date.now() - started
      const msg = err && err.message ? String(err.message) : String(err)
      const shot = await snapshot()
      const file = dumpDom(dumpDir, s.name.replace(/[^0-9A-Za-z一-龥]+/g, '_'), shot)
      results.push({ name: s.name, ok: false, detail: msg, ms })
      log(`SYNC_STEP_FAIL ${s.name} (${ms}ms) :: ${msg}`)
      if (file) log(`SYNC_STEP_DUMP ${file}`)
      break
    }
  }

  const okCount = results.filter((r) => r.ok).length
  const failed = results.find((r) => !r.ok)
  log(`SYNC_SELFTEST ${failed ? 'FAIL' : 'OK'} ${okCount}/${steps.length} 用时 ${Math.round((Date.now() - t0) / 1000)}s`)
  if (failed) log(`SYNC_SELFTEST_FIRST_FAIL ${failed.name} :: ${failed.detail}`)
  return { ok: !failed && okCount === steps.length, results }
}

module.exports = { runSyncSelftest, apiLogin, apiRegister, prelude: PRELUDE }
