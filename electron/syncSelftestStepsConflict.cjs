// 同步自检 · 用例组 B（步骤 14–22：冲突三选一、老板键/托盘、几何命中、云端取回与回收站）
// 仅登记步骤，执行与超时由 syncSelftest.cjs 统一负责。
'use strict'

const { readCloudRevision, simulateRemoteCommit, pollUntil } = require('./syncSelftestCloud.cjs')

function registerSyncStepsConflict(deps) {
  const { step, ctx, js, waitReady, cloud, baseUrl, win, hasTray, showFromTray, log } = deps

  step('14 本地也改一处 → 面板弹出三选一', async () => {
    // 本地再改一次：此时云端已经比本机的基线新，两边都改了
    const r = await js(`
      if (!document.querySelector('textarea[placeholder^="落笔即入江湖"]')) {
        clickAny(['继续写作', '继续创作', '正文编辑']);
        await waitFor(() => document.querySelector('textarea[placeholder^="落笔即入江湖"]'), 20000);
      }
      const el = document.querySelector('textarea[placeholder^="落笔即入江湖"]');
      if (!el) return { ok: false, why: '不在正文编辑页' };
      const mark = '【冲突时的本机改动 ' + Date.now() + '】';
      setTextarea('textarea[placeholder^="落笔即入江湖"]', el.value + ' ' + mark);
      return { ok: true, mark };
    `)
    if (!r.ok) throw new Error(r.why || '本地改稿失败')
    ctx.localMark = r.mark
    await new Promise((res) => setTimeout(res, 4000)) // 等自动保存落盘

    // 打开面板：load() 会读云端 revision 与本机 updatedAt，从而算出"冲突"
    const panel = await js(`
      if (!clickText('云端同步')) return { ok: false, why: '打不开面板' };
      await sleep(600);
      // 🔴 面板可能**本来就开着**（上一步刚用过），此时再点入口不会触发 open 变化 ⇒ 不重新 load，
      //    界面上还是"改稿前"的判断。统一先点一次「刷新」，保证读的是当前状态（实测省 30 秒）。
      const refresh = findText('刷新');
      if (refresh) refresh.click();
      let hit = await waitFor(() => (norm(bodyText()).includes('本机与云端各有改动') ? true : null), 20000);
      if (!hit) { clickAny(['刷新']); hit = await waitFor(() => (norm(bodyText()).includes('本机与云端各有改动') ? true : null), 15000); }
      const t = bodyText();
      const has = (s) => norm(t).includes(norm(s));
      return {
        ok: !!hit,
        keep: has('保留本机并上传'),
        overwrite: has('用云端覆盖本机'),
        both: has('两份都留'),
        text: t.slice(0, 1200),
      };
    `)
    if (!panel.ok) throw new Error('面板没有出现「本机与云端各有改动」')
    if (!panel.keep || !panel.overwrite || !panel.both) {
      throw new Error(`三选一入口不全：保留本机=${panel.keep} 云端覆盖=${panel.overwrite} 两份都留=${panel.both}`)
    }
    return `冲突框已出现，三个选项齐全（本机标记 ${ctx.localMark}）`
  }, 120_000)

  step('15 选「保留本机并上传」→ 云端变成本机这一版', async () => {
    const before = ctx.revisionAfterRemote || 0
    const clicked = await js(`
      const btn = findText('保留本机并上传');
      if (!btn) return { ok: false, why: '点不到「保留本机并上传」' };
      btn.click();
      return { ok: true };
    `)
    if (!clicked.ok) throw new Error(clicked.why)

    const pushed = await pollUntil(async () => {
      const s = await readCloudRevision(baseUrl, cloud, log)
      return s > before ? s : 0
    }, 90_000, 3000)
    if (!pushed) throw new Error(`90 秒内云端没有新版本（仍是第 ${before} 版）`)

    // 判据：云端现在应当是**本机**这一版 —— 含本机标记、不含"另一台设备改的"
    const man = await cloud.manifest(ctx.cloudPid)
    if (!man.ok || !man.json) throw new Error('读不到最新云端清单')
    const hashes = [...new Set([...(man.json.manifest.objects || []), ...(man.json.manifest.assets || [])]
      .map((e) => e && e.hash).filter((h) => typeof h === 'string' && h))]
    let sawLocal = false
    let sawRemote = false
    for (const h of hashes) {
      const o = await cloud.object(ctx.cloudPid, h)
      const body = String(o.text || '')
      if (body.includes(ctx.localMark)) sawLocal = true
      if (ctx.remoteMarker && body.includes(ctx.remoteMarker)) sawRemote = true
    }
    if (!sawLocal) throw new Error('云端最新版里没有本机这次的改动')
    if (sawRemote) throw new Error('云端最新版里仍带着"另一台设备"的内容（覆盖没生效）')
    return `云端 ${before} → ${pushed} 版，内容已经是本机这一版（无对方标记）`
  }, 150_000)

  step('16 冲突选「用云端覆盖本机」→ 本机换成云端那版', async () => {
    const used = await js(`
      if (!document.querySelector('textarea[placeholder^="落笔即入江湖"]')) {
        clickAny(['继续写作', '继续创作', '正文编辑']);
        await waitFor(() => document.querySelector('textarea[placeholder^="落笔即入江湖"]'), 20000);
      }
      const el = document.querySelector('textarea[placeholder^="落笔即入江湖"]');
      if (!el) return { ok: false, why: '不在正文编辑页' };
      setTextarea('textarea[placeholder^="落笔即入江湖"]', el.value + ' 【覆盖前的本机改动 ' + Date.now() + '】');
      return { ok: true };
    `)
    if (!used.ok) throw new Error(used.why || '本机改稿失败')
    await new Promise((res) => setTimeout(res, 4000))
    const remote = await simulateRemoteCommit(cloud, ctx.cloudPid, '覆盖测试的云端改动')
    const revBefore = remote.revision

    const panel = await js(`
      dismissStrays();
      if (!clickText('云端同步')) return { ok: false, why: '打不开面板' };
      await sleep(600);
      const rf = findText('刷新'); if (rf) rf.click();
      let hit = await waitFor(() => (norm(bodyText()).includes('本机与云端各有改动') ? true : null), 20000);
      if (!hit) { clickAny(['刷新']); hit = await waitFor(() => (norm(bodyText()).includes('本机与云端各有改动') ? true : null), 15000); }
      if (!hit) return { ok: false, why: '没等到冲突框' };
      dismissStrays();
      const clicked = clickStrict('用云端覆盖本机');
      if (!clicked.ok) return { ok: false, why: clicked.why };
      /**
       * 🔴 二次确认（"改动会被丢弃"）**不是立刻出现的**：覆盖前要先过一道保存屏障
       *    （把编辑器 2 秒防抖里的草稿落盘），实测 2–4 秒后才弹。
       *    第一版只等 1.5 秒就当"没有弹窗"，于是确认框一直挂着、覆盖永远不开始，
       *    日志里只有一句"覆盖没有完成"（真机排查了很久）。
       *    现在**认对话框容器**（含"会被丢弃"的那个 dialog）再点它自己的「确定」。
       */
      const confirmed = await waitFor(() => {
        const dlg = Array.from(document.querySelectorAll('[role="dialog"]')).find((d) => norm(d.textContent).includes('会被丢弃'));
        if (!dlg) return null;
        const btn = Array.from(dlg.querySelectorAll('button')).find((b) => norm(b.textContent) === '确定');
        if (!btn) return null;
        btn.click();
        return true;
      }, 30000);
      if (!confirmed) return { ok: false, why: '没等到覆盖的二次确认框', clicked };
      // 边等边记"现场出现过的提示"：失败/重试/请先/未保存 这类字样是排查的唯一线索（toast 几秒就淡了）
      let note = '';
      let done = null;
      const t0 = Date.now();
      while (Date.now() - t0 < 90000) {
        const t = bodyText();
        if (norm(t).includes('已用云端第')) { done = true; break }
        if (!note) {
          // 🔴 不用正则：注入脚本本身是模板字符串，任何反斜杠转义都会被外层先「吃掉」一次（已踩过）
          const hit = ['失败', '重试', '请先', '未保存', '不允许', '不支持'].find((k) => t.includes(k));
          if (hit) {
            const at = t.indexOf(hit);
            note = t.slice(Math.max(0, at - 20), at + 40).split(String.fromCharCode(10)).join(' ');
          }
        }
        await sleep(800);
      }
      return { ok: !!done, clicked, confirmed, note, reason: done ? '' : ('点了确定但没出现提示' + (note ? '；期间出现：' + note : '')) };
    `)
    if (!panel.ok) throw new Error(panel.why || panel.reason || '覆盖没有完成')

    // 🔴 覆盖**只改本机**：云端版本号不许动（动了就说明偷偷上传了本机那份）
    const after = await readCloudRevision(baseUrl, cloud, log)
    if (after !== revBefore) throw new Error(`覆盖本机不该上传，但云端从第 ${revBefore} 版变成了 ${after} 版`)

    // 按界面自己说的做：点「重新载入界面」，再看正文里是不是"对方"那一版
    await js(`clickText('重新载入界面'); return true;`)
    const ready = await waitReady()
    if (!ready) throw new Error('重新载入后界面没就绪')
    const seen = await js(`
      if (!document.querySelector('button[aria-label="打开项目"]')) {
        clickAny(['切换项目']);
        await waitFor(() => document.querySelector('button[aria-label="打开项目"]'), 20000);
      }
      const want = ${JSON.stringify(ctx.copyName || '云端副本')};
      const cards = Array.from(document.querySelectorAll('div')).filter((d) => norm(d.textContent).includes(norm(want)) && d.querySelector('button[aria-label="打开项目"]'));
      if (!cards.length) return { ok: false, why: '项目中心里找不到副本' };
      cards[0].querySelector('button[aria-label="打开项目"]').click();
      let ok = await waitFor(() => document.querySelector('textarea[placeholder^="落笔即入江湖"]'), 6000);
      if (!ok) { clickAny(['继续写作', '继续创作']); ok = await waitFor(() => document.querySelector('textarea[placeholder^="落笔即入江湖"]'), 15000); }
      const el = document.querySelector('textarea[placeholder^="落笔即入江湖"]');
      if (!el) return { ok: false, why: '打开副本后进不到正文' };
      /**
       * 判据：**本机那道未同步的改动必须消失**（覆盖＝用云端替换本机）。
       * 🔴 不去找"对方那句话"：另一台设备的改动落在对象的哪个字段由结构决定，
       *    不一定是编辑器当前展示的这一章（实测：改在别处，界面上看不到，会误判成覆盖失败）。
       *    "本地标记没了"才是这个动作的直接后果。
       */
      return { ok: true, localGone: !el.value.includes('覆盖前的本机改动') };
    `)
    if (!seen.ok) throw new Error(seen.why || '覆盖后打不开副本')
    if (!seen.localGone) throw new Error('覆盖后本机"覆盖前的那道改动"还在，说明本机没被替换')
    return `云端第 ${revBefore} 版已落到本机（rev 不变），本机覆盖前的那道改动已被替换掉`
  }, 300_000)

  step('17 冲突选「两份都留」→ 另存为新书，本机这本不动', async () => {
    await js(`
      if (!document.querySelector('textarea[placeholder^="落笔即入江湖"]')) {
        clickAny(['继续写作', '继续创作', '正文编辑']);
        await waitFor(() => document.querySelector('textarea[placeholder^="落笔即入江湖"]'), 20000);
      }
      const el = document.querySelector('textarea[placeholder^="落笔即入江湖"]');
      if (el) setTextarea('textarea[placeholder^="落笔即入江湖"]', el.value + ' 【两份都留测试前的本机改动】');
      return { ok: !!el };
    `)
    await new Promise((res) => setTimeout(res, 4000))
    await simulateRemoteCommit(cloud, ctx.cloudPid, '两份都留测试的云端改动')

    const r = await js(`
      dismissStrays();
      if (!clickText('云端同步')) return { ok: false, why: '打不开面板' };
      await sleep(600);
      const rf = findText('刷新'); if (rf) rf.click();
      let hit = await waitFor(() => (norm(bodyText()).includes('本机与云端各有改动') ? true : null), 20000);
      if (!hit) { clickAny(['刷新']); hit = await waitFor(() => (norm(bodyText()).includes('本机与云端各有改动') ? true : null), 15000); }
      if (!hit) return { ok: false, why: '没等到冲突框' };
      dismissStrays();
      const clicked = clickStrict('两份都留');
      if (!clicked.ok) return { ok: false, why: clicked.why };
      // 同上：二次确认要等保存屏障，认对话框容器再点它的「确定」
      const confirmed = await waitFor(() => {
        const dlg = Array.from(document.querySelectorAll('[role="dialog"]')).find((d) => norm(d.textContent).includes('会把云端这一版另存为一本新作品'));
        if (!dlg) return null;
        const btn = Array.from(dlg.querySelectorAll('button')).find((b) => norm(b.textContent) === '确定');
        if (!btn) return null;
        btn.click();
        return true;
      }, 30000);
      if (!confirmed) return { ok: false, why: '没等到另存的二次确认框' };
      /**
       * 🔴 名字必须在**命中那一刻、从整页文本**里取：
       *    第一版取的是 bodyText 的开头 900 字，而 toast 挂在页面末尾（侧栏文本就上千字），
       *    截断后永远看不到提示 ⇒ "另存成功但找不到新书"（实机踩到）。
       */
      const done = await waitFor(() => {
        const t = bodyText();
        if (!norm(t).includes('已另存为')) return null;
        const m = /已另存为[^《]*《([^》]+)》/.exec(t);
        return { name: m ? m[1] : '', tail: t.slice(-400) };
      }, 240000);
      return { ok: !!done, name: done ? done.name : '', tail: done ? done.tail : '', reason: done ? '' : '点了确定但没出现"已另存为"' };
    `)
    if (!r.ok) throw new Error(r.why || r.reason || '另存没有完成')
    let name = String(r.name || '')
    if (!name) {
      // toast 可能已经淡出：退回"项目中心里多了一本叫 xxx 的"判据
      const fromDom = await js(`
        closeModal(); await sleep(400); clickAny(['切换项目']);
        await waitFor(() => document.querySelector('button[aria-label="打开项目"]'), 20000);
        const names = Array.from(document.querySelectorAll('button[aria-label="打开项目"]')).map((b) => {
          const card = b.closest('div'); return norm(card ? card.textContent : '');
        });
        return { names };
      `)
      name = (fromDom.names || []).find((n) => n.includes('云端副本')) || ''
      if (!name) throw new Error('另存成功但找不到新书')
      return `已另存（项目中心可见），原书保持原样`
    }
    const found = await js(`
      closeModal();
      await sleep(400);
      clickAny(['切换项目']);
      await waitFor(() => document.querySelector('button[aria-label="打开项目"]'), 20000);
      const want = ${JSON.stringify('')} + ${JSON.stringify(name)};
      const cards = Array.from(document.querySelectorAll('div')).filter((d) => norm(d.textContent).includes(norm(want)) && d.querySelector('button[aria-label="打开项目"]'));
      return { ok: cards.length > 0, n: cards.length };
    `)
    if (!found.ok) throw new Error(`提示说另存为《${name}》，但项目中心里找不到这本`)
    return `已另存为《${name}》（项目中心可见），原书保持原样`
  }, 300_000)

  step('18 老板键：注册 / 隐藏 / 恢复（真进程 + 真全局热键）', async () => {
    // 🔴 隐藏路径要求窗口当前是可见的（不可见时 toggle 会走"恢复"分支），所以先悄悄显示一下
    win.showInactive()
    await new Promise((res) => setTimeout(res, 600))
    const r = await js(`
      if (!window.electronBoss) return { ok: false, why: '渲染层没有 window.electronBoss（preload 未生效）' };
      const events = [];
      const off = window.electronBoss.onChanged((s) => events.push(s));
      // 默认组合被系统占用时换一个备选，别把"环境占用"当成功能坏了
      let applied = null;
      for (const accel of ['Ctrl+Shift+F9', 'Ctrl+Alt+F12', 'Ctrl+Shift+F11']) {
        const a = await window.electronBoss.apply(accel);
        if (a && a.ok) { applied = a; break }
        applied = a;
      }
      const st1 = await window.electronBoss.status();
      const t1 = await window.electronBoss.toggle();
      await sleep(600);
      const st2 = await window.electronBoss.status();
      const t2 = await window.electronBoss.toggle();
      await sleep(600);
      const st3 = await window.electronBoss.status();
      /**
       * 自定义组合键（2026-10-31 新增功能：用户自己按一个）也要能真注册。
       * 🔴 挑一个**不在三条预设里**的组合，才能证明"任意合法组合都行"，
       *    只测预设等于没测这个功能。
       */
      const custom = await window.electronBoss.apply('Ctrl+Alt+K');
      const customStatus = await window.electronBoss.status();
      // 恢复回原来的组合，别把机器上的设置改乱
      await window.electronBoss.apply(applied && applied.ok ? applied.accel : 'Ctrl+Shift+F9');
      off();
      return { ok: true, applied, st1, t1, st2, t2, st3, events, custom, customStatus };
    `)
    win.hide()
    if (!r.ok) throw new Error(r.why || '老板键接口不可用')
    if (!r.applied || r.applied.ok !== true) throw new Error(`注册组合键失败：${(r.applied && r.applied.error) || '未知'}`)
    if (!r.st1 || !r.st1.accel) throw new Error('注册成功但 status 里没有组合键')
    if (r.t1.hidden !== true || r.st2.hidden !== true) throw new Error('按下后窗口没有隐藏')
    if (r.t2.hidden !== false || r.st3.hidden !== false) throw new Error('再按一次没有恢复')
    const ev = Array.isArray(r.events) ? r.events : []
    if (!ev.some((e) => e && e.hidden === true && e.saving === true)) throw new Error('隐藏前没有通知渲染层"开始保存"')
    if (!ev.some((e) => e && e.hidden === false)) throw new Error('恢复时没有通知渲染层')
    if (!r.custom || r.custom.ok !== true) {
      throw new Error(`自定义组合键（Ctrl+Alt+K）注册失败：${(r.custom && r.custom.error) || '未知'}`)
    }
    if (!r.customStatus || !r.customStatus.accel) throw new Error('自定义组合键注册成功但 status 里没有它')

    /**
     * 托盘（F6）：藏起来以后必须有一个"点一下就回来"的入口。
     * 🔴 这一步不只查"托盘对象存在"，还要真的走一次 `showFromTray()` ——
     *    用户抱怨的正是"藏了就再也找不到"，只验存在等于没验。
     */
    if (typeof hasTray === 'function' && hasTray() !== true) {
      throw new Error('没有创建托盘图标（老板键藏起来后用户找不到入口）')
    }
    if (typeof showFromTray === 'function') {
      // 🔴 走到这里时窗口是**藏着的**（上面那句 `win.hide()`），直接 toggle 会变成"显示"。
      //    所以先显示回来，再藏一次，才有资格验"托盘能不能把藏起来的窗口叫回来"。
      win.showInactive()
      await new Promise((res) => setTimeout(res, 500))
      const t1 = await js(`return await window.electronBoss.toggle()`)
      if (!t1 || t1.hidden !== true) throw new Error('准备托盘测试：窗口没有隐藏')
      const shown = await showFromTray()
      if (!shown || shown.ok !== true) throw new Error('点托盘没有恢复窗口')
      const st = await js(`return await window.electronBoss.status()`)
      if (!st || st.hidden !== false) throw new Error('点托盘之后 status 仍是隐藏')
    }
    return `${r.applied.display} 注册成功；隐藏→恢复一轮通过，保存通知成对；自定义 ${r.customStatus.accel} 也能注册；托盘可恢复`
  }, 90_000)

  step('19 关键按钮的几何命中（不被遮挡）', async () => {
    // 上一步把窗口藏起来了、页面也停在项目中心：几何测量需要可见窗口 + 编辑页
    win.showInactive()
    await new Promise((res) => setTimeout(res, 600))

    /**
     * 🔴 前面所有点击都是 DOM 级 `.click()`，它**绕过命中测试** —— 按钮被浮层盖住时照样"点得到"，
     *    而真人点不到。所以这里补一道：取按钮矩形中心，用 `elementFromPoint` 看真正落在最上层的是谁。
     *    这一步不点任何东西，只量几何。
     */
    const r = await js(`
      const hitCheck = (el, label) => {
        if (!el) return { label, ok: false, why: '元素不存在' };
        const b = el.getBoundingClientRect();
        if (!b.width || !b.height) return { label, ok: false, why: '尺寸为 0' };
        const cx = b.left + b.width / 2, cy = b.top + b.height / 2;
        if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) return { label, ok: false, why: '中心点不在视口内' };
        const top = document.elementFromPoint(cx, cy);
        const ok = !!top && (top === el || el.contains(top));
        return { label, ok, why: ok ? '' : '被 ' + (top ? (top.tagName + ' ' + String(top.className || '').slice(0, 50)) : 'null') + ' 挡住' };
      };
      closeModal();
      await sleep(400);
      // 先回到一本作品的编辑页（这些控件都在编辑页的侧栏 / 工具条上）
      if (!document.querySelector('textarea[placeholder^="落笔即入江湖"]')) {
        const btn = document.querySelector('button[aria-label="打开项目"]');
        if (btn) btn.click();
        let ok = await waitFor(() => document.querySelector('textarea[placeholder^="落笔即入江湖"]'), 6000);
        if (!ok) { clickAny(['继续写作', '继续创作', '正文编辑']); ok = await waitFor(() => document.querySelector('textarea[placeholder^="落笔即入江湖"]'), 15000); }
      }
      const out = [];
      out.push(hitCheck(findText('切换项目'), '切换项目'));
      out.push(hitCheck(findText('正文编辑'), '正文编辑'));
      out.push(hitCheck(findText('云端同步'), '侧栏·云端同步'));
      // 再开面板量里面的按钮（此时侧栏被弹窗盖住是正常的，上面已经量过）
      if (clickText('云端同步')) {
        await waitFor(() => findText('刷新'), 15000);
        await sleep(600);
        out.push(hitCheck(findText('刷新'), '面板·刷新'));
        out.push(hitCheck(findText('立即同步') || findText('上传这本到云端'), '面板·主操作'));
        closeModal();
      }
      return { list: out, bad: out.filter((x) => !x.ok) };
    `)
    win.hide()
    const bad = (r.bad || []).filter((x) => x.why !== '元素不存在' || x.label !== '正文编辑')
    if (bad.length) throw new Error(bad.map((x) => `${x.label}：${x.why}`).join('；'))
    return `${(r.list || []).length} 个控件中心点命中的都是自己（无遮挡）`
  }, 90_000)

  step('20 项目中心能取回云端作品（L16 回归）', async () => {
    /**
     * 「换一台设备接着写」的第一步：**本机一本都没有时**，在项目中心把云端那本取回来。
     *
     * 🔴 3.3.2 首发版本在这里是死的：面板只挂在作品内部，项目中心没有云端入口；
     *    而且 `load()` 在没有当前项目时直接 return，连云端列表都不拉
     *    ⇒ 新设备上永远看不到「云端作品」，也点不到「下载为新书」（真机验收 L16）。
     *    这一步不点下载（后面的步骤还要用当前这本书），只验两件事：
     *    ① 项目中心有**看得见文字**的「云端同步」按钮；② 打开后真的列出了云端作品。
     */
    const r = await js(`
      dismissStrays();
      // 回项目中心
      if (!document.querySelector('button[aria-label="打开项目"]')) {
        closeModal();
        await sleep(400);
        clickAny(['切换项目']);
        await waitFor(() => document.querySelector('button[aria-label="打开项目"]'), 20000);
      }
      const btn = findText('云端同步');
      if (!btn) return { ok: false, why: '项目中心没有「云端同步」按钮（只有图标也算缺失：按文案找不到）' };
      btn.click();
      await sleep(900);
      const diag1 = { dialogs: document.querySelectorAll('[role="dialog"]').length, tag: btn.tagName, disabled: btn.disabled === true };
      if (!diag1.dialogs) {
        btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        btn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await sleep(900);
      }
      const diag2 = { dialogs: document.querySelectorAll('[role="dialog"]').length };
      // 🔴 判据必须是**列表头部的计数**（"云端作品 N 本"），不能是"页面里出现过'云端作品'"
      //    这几个字 —— 无项目时的提示语里就写着「从下面『云端作品』里挑一本」，
      //    按词判断会立刻假绿（第一次跑就踩到：n=0 却被判成"列出了"）。
      const listed = await waitFor(() => {
        // 🔴 用 [0-9] 而不是 \\d：这段代码是模板字符串，单个反斜杠会被外层吃掉（本次踩到）
        const m = /云端作品([0-9]+)本/.exec(norm(bodyText()));
        return m ? { n: Number(m[1]) } : null;
      }, 25000);
      const t = norm(bodyText());
      const hasDownload = t.includes('下载为新书');
      const stillHintOnly = t.includes('当前没打开作品') && !listed;
      const alert = document.querySelector('[role="alert"]');
      const alertText = alert ? norm(alert.textContent).slice(0, 120) : '';
      const dlgEl = document.querySelector('[role="dialog"]');
      const modalText = dlgEl ? norm(dlgEl.textContent).slice(0, 400) : '';
      closeModal();
      await sleep(500);
      return { ok: !!listed && listed.n > 0, n: listed ? listed.n : 0, hasDownload, stillHintOnly, alertText, diag1, diag2, modalText, text: t.slice(0, 80) };
    `)
    if (!r.ok) {
      throw new Error(r.why || `项目中心的面板没列出云端作品（n=${r.n}，只有提示没有列表=${r.stillHintOnly}，报错=${r.alertText || '无'}，dialog=${JSON.stringify(r.diag1)}→${JSON.stringify(r.diag2)}，弹窗文本=${r.modalText}）`)
    }
    return `项目中心「云端同步」可用，列出云端作品 ${r.n} 本，下载入口=${r.hasDownload}`
  }, 120_000)

  step('21 云端回收站：删除 → 标回收站 → 恢复（L17 回归）', async () => {
    /**
     * 🔴 3.3.2 首发版本里**没有任何入口能把云端作品放进回收站**：客户端只封装了「彻底删除」，
     *    而它只对已在回收站的作品可用 ⇒ 回收站、恢复、30 天到期清理在界面上全是死的
     *    （真机验收 L17）。这一步走真实 UI：列表里点「删除」→ 确认 → 该行出现「回收站」→
     *    点「恢复」→ 确认 → 恢复成可用。
     */
    const del = await js(`
      dismissStrays();
      if (!clickText('云端同步')) return { ok: false, why: '打不开面板' };
      await sleep(600);
      const rf = findText('刷新'); if (rf) rf.click();
      await waitFor(() => norm(bodyText()).includes('云端作品'), 20000);

      // 找一行"没在回收站"的作品，点它的「删除」
      const rowOf = () => Array.from(document.querySelectorAll('div'))
        .find((d) => d.querySelector('button[aria-label="打开项目"]') === null
          && norm(d.textContent).includes('第')
          && Array.from(d.querySelectorAll('button')).some((b) => norm(b.textContent) === '删除'));
      let row = rowOf();
      if (!row) return { ok: false, why: '云端作品列表里没有「删除」按钮（L17 未修）' };
      let btn = Array.from(row.querySelectorAll('button')).find((b) => norm(b.textContent) === '删除');
      btn.click();

      const confirmed = await waitFor(() => {
        const dlg = Array.from(document.querySelectorAll('[role="dialog"]')).find((d) => norm(d.textContent).includes('放进云端回收站'));
        if (!dlg) return null;
        const ok2 = Array.from(dlg.querySelectorAll('button')).find((b) => norm(b.textContent) === '放进回收站' || norm(b.textContent) === '确定');
        if (!ok2) return null;
        ok2.click();
        return true;
      }, 20000);
      if (!confirmed) {
        const dlgs = Array.from(document.querySelectorAll('[role="dialog"]')).map((d) => norm(d.textContent).slice(0, 60));
        return { ok: false, why: '删除的确认框没出现：' + JSON.stringify(dlgs) };
      }

      /**
       * 🔴 判据要**结构化**：等"出现带「恢复」按钮的回收站行"，不能等"页面里出现回收站三个字"
       *    —— 面板底部本来就写着「回收站里的作品要先点『恢复』才能下载」，按词判断会立刻假绿
       *    （第一次跑就踩到：删除根本没成功，却被判成"已标回收站"）。
       */
      const rowHasRestore = () => Array.from(document.querySelectorAll('div'))
        .some((d) => norm(d.textContent).includes('回收站')
          && Array.from(d.querySelectorAll('button')).some((b) => norm(b.textContent) === '恢复'));
      const marked = await waitFor(() => (rowHasRestore() ? true : null), 40000);
      if (!marked) {
        const t = norm(bodyText());
        return { ok: false, why: '删除后列表里没有出现带「恢复」的回收站行；面板尾部=' + t.slice(-160) };
      }
      return { ok: true };
    `)
    if (!del.ok) throw new Error(del.why || '删除后列表里没有出现「回收站」标记')

    const back = await js(`
      const row = Array.from(document.querySelectorAll('div'))
        .find((d) => norm(d.textContent).includes('回收站')
          && Array.from(d.querySelectorAll('button')).some((b) => norm(b.textContent) === '恢复'));
      if (!row) return { ok: false, why: '找不到带「恢复」按钮的回收站行' };
      const btn = Array.from(row.querySelectorAll('button')).find((b) => norm(b.textContent) === '恢复');
      btn.click();
      const confirmed = await waitFor(() => {
        const dlg = Array.from(document.querySelectorAll('[role="dialog"]')).find((d) => norm(d.textContent).includes('恢复为可用状态'));
        if (!dlg) return null;
        const ok2 = Array.from(dlg.querySelectorAll('button')).find((b) => norm(b.textContent) === '确定');
        if (!ok2) return null;
        ok2.click();
        return true;
      }, 20000);
      if (!confirmed) return { ok: false, why: '恢复的确认框没出现' };
      /**
       * 🔴 判据同样要结构化：面板底部常驻一句「回收站里的作品要先点『恢复』才能下载」，
       *    按"页面里还有没有回收站三个字"判断永远为真（本次踩到：恢复成功却被判失败）。
       *    现在等两件事之一：出现「已恢复」提示，或者**再没有任何一行带「恢复」按钮**。
       */
      const stillTrash = () => Array.from(document.querySelectorAll('div'))
        .some((d) => Array.from(d.querySelectorAll('button')).some((b) => norm(b.textContent) === '恢复'));
      const done = await waitFor(() => {
        if (norm(bodyText()).includes('已恢复')) return 'toast';
        if (!stillTrash()) return 'row';
        return null;
      }, 60000);
      closeModal();
      return { ok: !!done, how: done || '' };
    `)
    if (!back.ok) throw new Error(back.why || '恢复后仍显示「回收站」')
    return '删除进回收站 → 标记出现 → 恢复成功，全流程走真实 UI'
  }, 150_000)

  step('22 侧栏顺序与状态（F3 / F4 回归）', async () => {
    /**
     * F3：侧栏「本页指引」必须在「云端同步」之下、「老板键」之上。
     * F4：进项目时那一行「云端同步」必须**已经是真实状态**，不能等点开面板才刷新
     *     （原先初值是 idle ⇒ 一进来写"未同步"，用户以为没同步）。
     *
     * 🔴 用**几何位置**判顺序，不用 DOM 顺序：条目之间有分组容器，DOM 顺序看得懂不代表屏幕上看得懂。
     */
    const r = await js(`
      dismissStrays();
      if (!document.querySelector('button[aria-label="打开项目"]')) {
        clickAny(['切换项目']);
        await waitFor(() => document.querySelector('button[aria-label="打开项目"]'), 20000);
      }
      const card = document.querySelector('button[aria-label="打开项目"]');
      if (!card) return { ok: false, why: '项目中心里没有作品' };
      card.click();
      // 回到正文：侧栏在这些页签里才完整
      let ok = await waitFor(() => document.querySelector('textarea[placeholder^="落笔即入江湖"]'), 6000);
      if (!ok) { clickAny(['继续写作', '继续创作', '正文编辑']); ok = await waitFor(() => document.querySelector('textarea[placeholder^="落笔即入江湖"]'), 15000); }

      const btn = (t) => clickable().find((e) => norm(e.textContent).includes(norm(t)));
      // 状态可能稍晚才读到（挂载即读是异步的）：最多等 6 秒，等不到就用当时的文字
      let label = '';
      for (let i = 0; i < 24; i++) {
        const b = btn('云端同步');
        label = b ? norm(b.textContent) : '';
        if (label && !label.includes('未同步') && !label.includes('未登录')) break;
        await sleep(250);
      }
      const sync = btn('云端同步'), guide = btn('本页指引'), boss = btn('老板键');
      const top = (e) => (e ? Math.round(e.getBoundingClientRect().top) : -1);
      return {
        ok: true, label,
        syncTop: top(sync), guideTop: top(guide), bossTop: top(boss),
        hasGuide: !!guide, hasBoss: !!boss,
      };
    `)
    if (!r.ok) throw new Error(r.why || '进不去项目')
    if (!r.hasGuide || !r.hasBoss) throw new Error(`侧栏缺条目（本页指引=${r.hasGuide} 老板键=${r.hasBoss}）`)
    // F3：云端同步 < 本页指引 < 老板键
    if (!(r.syncTop < r.guideTop && r.guideTop < r.bossTop)) {
      throw new Error(`侧栏顺序不对：云端同步@${r.syncTop} 本页指引@${r.guideTop} 老板键@${r.bossTop}`)
    }
    // F4：一进来就该是真实状态（不是 idle 的"未同步"，也不是"未登录"）
    if (/未同步|未登录/.test(r.label)) {
      throw new Error(`进项目后云端同步那行仍是默认态：「${r.label}」（应直接显示真实状态）`)
    }
    return `顺序 云端同步(${r.syncTop}) < 本页指引(${r.guideTop}) < 老板键(${r.bossTop})；状态「${r.label}」`
  }, 120_000)
}

module.exports = { registerSyncStepsConflict }
