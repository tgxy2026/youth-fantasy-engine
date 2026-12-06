// 同步自检 · 用例组 A（步骤 01–13：账号、登录、建书、上传/下载、自动同步）
// 仅登记步骤，执行与超时由 syncSelftest.cjs 统一负责。
'use strict'

const { apiLogin, apiRegister, readCloudRevision, simulateRemoteCommit, pollUntil } = require('./syncSelftestCloud.cjs')

function registerSyncStepsCore(deps) {
  const { step, ctx, js, reloadRenderer, cloud, baseUrl, account, loginPassword, getToken, log } = deps

  step('01 账号就绪（主进程直连服务器）', async () => {
    let r = await apiLogin(baseUrl, account.name, account.password)
    // 401 = 账号还不存在（服务端开了开放注册时直接建一个一次性账号）
    if (!r.ok && r.status === 401) {
      const reg = await apiRegister(baseUrl, account.name, account.password)
      if (!reg.ok) throw new Error(`注册失败：${reg.error}（服务端需 YFE_REGISTER=open）`)
      r = await apiLogin(baseUrl, account.name, account.password)
    }
    if (!r.ok) throw new Error(`登录失败：${r.error}`)
    const who = r.user && r.user.name ? r.user.name : account.name
    return `账号 ${who} 会话就绪`
  })

  step('02 桌面登录（账号 + 密码，不跳浏览器）', async () => {
    /**
     * 🔴 3.3.2 · 2026-10-31 起**界面上的登录方式就是这条**（主人要求：不填网址、不跳浏览器）。
     *    自检必须走同一条路，否则测的是"已经没人用的回环 OAuth"，绿了也没意义。
     *    回环 + PKCE 的实现保留在 `main.cjs`（服务端那套接口还在），只是界面不再调用它。
     */
    if (getToken()) return '已有令牌，跳过'
    if (typeof loginPassword !== 'function') throw new Error('自检上下文没有 loginPassword（主进程接线漏了）')
    const r = await loginPassword({
      baseUrl,
      name: account.name,
      password: account.password,
    })
    if (!r.ok) throw new Error(`桌面登录失败：${r.error || '未知原因'}`)
    if (!getToken()) throw new Error('登录返回成功但令牌没落盘')
    await reloadRenderer()
    return `已登录 ${r.user && r.user.name ? r.user.name : account.name}，persisted=${r.persisted === true}（界面已重载）`
  })

  step('02b 渲染层看得见登录态（通道装配）', async () => {
    const r = await js(`
      const has = !!(window.electronAuth && typeof window.electronAuth.status === 'function');
      if (!has) return { has: false, ua: navigator.userAgent.slice(0, 120) };
      let st = null, origin = '';
      try { st = await window.electronAuth.status() } catch (e) { st = { error: String(e && e.message ? e.message : e) } }
      try { origin = (await window.electronAuth.origin()).origin } catch (e) { origin = 'ERR:' + String(e) }
      return { has: true, st, origin };
    `)
    if (!r.has) throw new Error(`渲染层没有 window.electronAuth（桌面判定或 preload 没生效）：${r.ua}`)
    if (!r.st || r.st.signedIn !== true) throw new Error(`渲染层读到的登录态是未登录：${JSON.stringify(r.st)}`)
    if (!r.origin) throw new Error('主进程没有回登录服务器 origin（同步请求没法拼地址）')
    return `signedIn=true origin=${r.origin}`
  })

  step('03 界面就绪', async () => {
    const r = await js(`
      const ok = await waitFor(() => (norm(bodyText()).length > 40 ? true : null), 60000);
      return { ok: !!ok, text: bodyText().slice(0, 600) };
    `)
    if (!r.ok) throw new Error('界面 60 秒内没有渲染出内容')
    return `首屏：${String(r.text).replace(/\s+/g, ' ').slice(0, 80)}…`
  })

  step('04 首次引导（若有则跳过）', async () => {
    const r = await js(`
      const skipped = clickAny(['跳过，直接进入项目管理', '跳过', '以后再说', '开始使用']);
      await sleep(400);
      return { skipped: skipped || '', text: bodyText().slice(0, 300) };
    `)
    return r.skipped ? `已点「${r.skipped}」` : '没有引导页，直接进入'
  })

  /**
   * 🔴 这里刻意**不用「创建示范项目」**：示范项目不参与备份，而「用云端覆盖本机」的第二步
   *    就是"先备份、备份不成就不覆盖"（`projectPullApply` 的 BACKUP 分支）。
   *    拿示范项目跑，覆盖会被安全闸正确拒绝 —— 看起来像功能坏了，实际是数据不合适（实机踩到）。
   *    所以自检从「一本普通书 + 一个章节」起步，与真实作者的书同构。
   */
  step('05 本地建一本普通作品', async () => {
    const has = await js(`return { n: document.querySelectorAll('button[aria-label="打开项目"]').length }`)
    if (has.n > 0) return `已有 ${has.n} 本，跳过创建`
    const name = `同步自检-${Date.now().toString(36)}`
    const r = await js(`
      dismissStrays();
      if (!clickText('新建小说项目')) return { ok: false, why: '项目中心没有「新建小说项目」' };
      await waitFor(() => document.querySelector('input[placeholder^="给这本书起个名字"]'), 10000);
      const input = document.querySelector('input[placeholder^="给这本书起个名字"]');
      if (!input) return { ok: false, why: '没有书名输入框' };
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, ${JSON.stringify(name)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(300);
      if (!clickText('创建并进入项目')) return { ok: false, why: '点不到「创建并进入项目」' };
      const ok = await waitFor(() => (norm(bodyText()).includes('当前项目') ? true : null), 90000);
      return { ok: !!ok };
    `)
    if (!r.ok) throw new Error(r.why || '没能建出新作品')
    ctx.bookName = name
    return `已建《${name}》并进入作品`
  })

  step('06 新建一个章节并写一段正文', async () => {
    const r = await js(`
      const body = () => document.querySelector('textarea[placeholder^="落笔即入江湖"]');
      // 新书落在「写作面板」：先试面板上的快捷入口，不行就走侧栏的「正文编辑」
      if (!body()) { clickAny(['继续写作', '继续创作', '正文编辑']); await sleep(2500); }
      if (!body()) { clickText('正文编辑'); await sleep(3000); }
      if (!body()) {
        /**
         * 空项目没有章节。空态面板里直接就有「新建自由章节」（自由章节不归卷，空书也能建）；
         * 右上角的「新建章节」是**图标按钮**（只有 title，没有文字）——用文案找它永远找不到，
         * 这是实机踩到的（日志只有一句"找不到「新建章节」"）。
         */
        if (!clickText('新建自由章节')) {
          if (!clickText('新建章节')) return { ok: false, why: '找不到新建章节的入口' };
          await sleep(500);
          if (!clickText('新建自由章节')) return { ok: false, why: '菜单里没有「新建自由章节」' };
        }
        await sleep(900);
        const okBtn = await waitFor(() => {
          const dlg = Array.from(document.querySelectorAll('[role="dialog"]')).find((d) => norm(d.textContent).includes('章'));
          if (!dlg) return null;
          const b = Array.from(dlg.querySelectorAll('button')).find((x) => norm(x.textContent) === '确定');
          return b || null;
        }, 10000);
        if (okBtn) okBtn.click();
        await waitFor(() => body(), 20000);
      }
      const el = body();
      if (!el) return { ok: false, why: '建完章节仍进不到正文', text: bodyText().slice(0, 400) };
      const mark = '【桌面自检标记 ' + new Date().toISOString() + '】';
      setTextarea('textarea[placeholder^="落笔即入江湖"]', '这是自检写下的第一句。 ' + mark);
      return { ok: true, mark };
    `)
    if (!r.ok) throw new Error(r.why || '没能进入正文编辑页')
    await new Promise((res) => setTimeout(res, 4000))
    ctx.mark = r.mark
    return `章节已建好并写入标记 ${r.mark}`
  })

  step('07 云端同步面板读到服务器', async () => {
    const r = await js(`
      if (!clickText('云端同步')) return { ok: false, why: '侧边栏没有「云端同步」入口' };
      const ok = await waitFor(() => (findText('刷新') ? true : null), 15000);
      await sleep(1200);
      // 面板自己的报错行带 role="alert"；只看它，避免把侧边栏的"未登录"当成面板报错
      const alert = document.querySelector('[role="alert"]');
      return { ok: !!ok, alert: alert ? norm(alert.textContent).slice(0, 120) : '', text: bodyText().slice(0, 1500) };
    `)
    if (!r.ok) throw new Error(r.why || '同步面板没有打开')
    if (r.alert) throw new Error(`面板报错：${r.alert}`)
    return '面板已打开且无报错'
  })

  step('08 上传这本到云端（建绑定）', async () => {
    const clicked = await js(`
      if (findText('立即同步')) return { skipped: true };
      if (!clickText('上传这本到云端')) return { ok: false, why: '没有「上传这本到云端」按钮' };
      return { ok: true };
    `)
    if (clicked.skipped) return '本机这本已绑定，跳过'
    if (!clicked.ok) throw new Error(clicked.why || '点不到上传按钮')
    /**
     * 🔴 不能等"按钮文案变成立即同步"：绑定是先建后推的，按钮几乎立刻翻字，
     *    而真正的上传要几秒（示范项目 40+ 个对象）。第一版就在这里判成功，
     *    随即读到空列表（已实机踩到）。判据必须是**服务器上真的多了一本**。
     */
    const got = await pollUntil(async () => {
      const l = await cloud.list()
      const ps = (l.json && l.json.projects) || []
      return ps.length ? ps : 0
    }, 120_000, 2000)
    if (!got) throw new Error('120 秒内云端还没出现这本作品（上传没成）')
    const p = got.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0]
    if (!(p.revision >= 1)) throw new Error(`云端作品 revision 还是 ${p.revision}，内容没提交上去`)
    return `云端《${p.name}》第 ${p.revision} 版`
  })

  step('09 下载为新书（副本绑定基线是否正确）', async () => {
    const before = await cloud.list()
    const pid = ((before.json && before.json.projects) || [])[0]
    if (!pid) throw new Error('云端列表为空，无法下载')
    const r = await js(`
      const name = ${JSON.stringify(pid.name || '')};
      if (!clickText('云端同步')) return { ok: false, why: '打不开面板' };
      await sleep(600);
      // 找到包含这本书名的那一行，点它自己的「下载为新书」
      const rows = Array.from(document.querySelectorAll('div')).filter((d) => norm(d.textContent).includes(name) && d.querySelector('button') && norm(d.textContent).includes('下载为新书'));
      const row = rows[rows.length - 1];
      if (!row) return { ok: false, why: '云端列表里没有这本书', text: bodyText().slice(0, 800) };
      const btn = Array.from(row.querySelectorAll('button')).find((b) => norm(b.textContent).includes('下载为新书'));
      if (!btn) return { ok: false, why: '这一行没有「下载为新书」' };
      btn.click();
      const ok = await waitFor(() => (norm(bodyText()).includes('已下载为') ? true : null), 90000);
      return { ok: !!ok, text: bodyText().slice(0, 800) };
    `)
    if (!r.ok) throw new Error(r.why || '下载没有完成')
    /**
     * 记下副本名。**不依赖 toast 文案**：副本名是程序拼的固定后缀
     * （`downloadCloudAsNew` 里 `${row.name}（云端副本）`），直接按云端名推更可靠；
     * toast 只当兜底（第一版靠解析 toast，实测取不到名字）。
     */
    const named = /已下载为[^《]*《([^》]+)》/.exec(String(r.text))
    ctx.copyName = (named && named[1]) || `${pid.name || ''}（云端副本）`
    ctx.downloadRevision = pid.revision || 0
    return `云端第 ${pid.revision} 版已落地为《${ctx.copyName || '（未取到名字）'}》`
  })

  step('10 打开副本并确认基线不落后', async () => {
    const r = await js(`
      closeModal();
      await sleep(400);
      // 回到项目中心：编辑器里没有项目卡片（下载完仍停在原来那本的编辑页）
      if (!document.querySelector('button[aria-label="打开项目"]')) {
        clickAny(['切换项目']);
        await waitFor(() => document.querySelector('button[aria-label="打开项目"]'), 20000);
      }
      if (!document.querySelector('button[aria-label="打开项目"]')) return { ok: false, why: '回不到项目中心' };
      // 🔴 认准"刚下载的那一本"：重复跑自检会留下多份副本，
      //    取"最后一个卡片"会挑到旧副本，于是基线对比必然对不上（实机踩到过）。
      const want = ${JSON.stringify(ctx.copyName || '')};
      const cards = Array.from(document.querySelectorAll('div')).filter((d) => (want ? norm(d.textContent).includes(norm(want)) : norm(d.textContent).includes('云端副本')) && d.querySelector('button[aria-label="打开项目"]'));
      // 🔴 同名副本可能有多份（重复跑自检留下）。项目中心按更新时间**倒序**，最新的一本在最前 ——
      //    取最后一张会挑到最早那本，基线必然对不上（实机踩到过）。
      const card = cards[0];
      if (!card) return { ok: false, why: '项目中心里没有刚下载的副本' };
      card.querySelector('button[aria-label="打开项目"]').click();
      // 打开后一般落在「写作面板」，编辑器不会自己出来 —— 先等 6 秒再点「继续写作」，
      // 不要在这里空等 30 秒（实测每次都白等）
      let ok = await waitFor(() => document.querySelector('textarea[placeholder^="落笔即入江湖"]'), 6000);
      // 打开后落在写作面板，正文入口要再点一下
      if (!ok) { clickAny(['继续写作', '继续创作']); ok = await waitFor(() => document.querySelector('textarea[placeholder^="落笔即入江湖"]'), 15000); }
      await sleep(1500);
      return { ok: true, editor: !!document.querySelector('textarea[placeholder^="落笔即入江湖"]') };
    `)
    if (!r.ok) throw new Error(r.why || '没能打开副本')
    // 打开同步面板，读「本机基于 第 N 版」与「云端版本 第 M 版」是否一致
    const panel = await js(`
      if (!clickText('云端同步')) return { ok: false };
      await sleep(1500);
      const t = bodyText();
      const base = (t.match(/本机基于 第 (\\d+) 版/) || [])[1] || '';
      const remote = (t.match(/云端版本 第 (\\d+) 版/) || [])[1] || '';
      return { ok: true, base: Number(base) || 0, remote: Number(remote) || 0, text: t.slice(0, 900) };
    `)
    if (!panel.ok) throw new Error('打不开同步面板')
    /**
     * 🔴 判据不能写"本机基于 == 云端当前"：打开一本作品会刷新 `updatedAt`，自动同步顺手推一版
     *    （内容相同、对象哈希相同，见验证记录"观察"那条），云端的版本号会随时变大。
     *    真正要守的是：**基线不许比"下载时那一版"还旧**（旧版 bug 就是带着源项目的 baseRevision
     *    过来，比如 base=9 而下载的是第 10 版 ⇒ 立刻假冲突）。
     */
    const want = ctx.downloadRevision || 0
    if (panel.base < want) {
      throw new Error(`副本基线比下载时那一版还旧：本机基于第 ${panel.base} 版，下载的是第 ${want} 版`)
    }
    if (/本机与云端各有改动/.test(String(panel.text || ''))) {
      throw new Error(`刚下载就判成冲突（本机基于第 ${panel.base} 版，云端第 ${panel.remote} 版）`)
    }
    return `下载第 ${want} 版 → 本机基于第 ${panel.base} 版、云端第 ${panel.remote} 版，未出现假冲突`
  })

  step('11 改副本正文 → 自动同步把改动推回云端', async () => {
    const revBefore = await readCloudRevision(baseUrl, cloud, log)
    const r = await js(`
        closeModal();
        await sleep(400);
        if (!document.querySelector('textarea[placeholder^="落笔即入江湖"]')) {
          clickAny(['继续写作', '继续创作', '正文编辑']);
          await waitFor(() => document.querySelector('textarea[placeholder^="落笔即入江湖"]'), 20000);
        }
        const el = document.querySelector('textarea[placeholder^="落笔即入江湖"]');
        if (!el) return { ok: false, why: '不在正文编辑页' };
        const mark = '【云端改稿 ' + Date.now() + '】';
        setTextarea('textarea[placeholder^="落笔即入江湖"]', el.value + ' ' + mark);
        return { ok: true, mark };
      `)
    if (!r.ok) throw new Error(r.why || '改正文失败')
    // 等自动保存落盘（正文有 2 秒防抖）：`updatedAt` 变了自动同步才认为"有改动"
    await new Promise((res) => setTimeout(res, 4000))

    /**
     * 桌面端**不会自动起自动同步**（规划 D6：每本显式开启），下载下来的副本也一样。
     * 所以这里先像用户那样把开关打开，再等 20 秒那一跳 —— 这才是真实操作序列。
     */
    const auto = await js(`
      if (!clickText('云端同步')) return { ok: false };
      await sleep(1200);
      if (norm(bodyText()).includes('自动同步已开启')) return { ok: true, already: true };
      const rows = Array.from(document.querySelectorAll('div')).filter((d) => norm(d.textContent).includes('自动同步') && d.querySelector('button'));
      const row = rows[rows.length - 1];
      const btn = row ? Array.from(row.querySelectorAll('button')).find((b) => norm(b.textContent) === '开启') : null;
      if (!btn) return { ok: false, why: '面板里没有「开启」自动同步的按钮' };
      btn.click();
      await sleep(1000);
      closeModal();
      return { ok: true, already: false };
    `)
    if (!auto.ok) throw new Error(auto.why || '打不开同步面板')

    const pushed = await pollUntil(async () => {
      const s = await readCloudRevision(baseUrl, cloud, log)
      return s > revBefore ? s : 0
    }, 75_000, 3000)
    if (!pushed) throw new Error(`75 秒内云端 revision 没变（仍是第 ${revBefore} 版）`)
    ctx.mark = r.mark
    return `云端 ${revBefore} → ${pushed} 版（本机标记 ${r.mark}，自动同步${auto.already ? '本已开启' : '刚开启'}）`
  }, 150_000)

  step('12 云端内容确实是刚改的那一句', async () => {
    /**
     * 🔴 只看 revision 变大不够：别的作品（比如自检第 6 步改过的原书）也可能在那几秒推一版，
     *    版本号照样变大，但推上去的不是我们改的那句。判据必须落在**云端对象里有没有这句话**。
     */
    if (!ctx.mark) throw new Error('上一步没拿到本次改稿的标记')
    const l = await cloud.list()
    const ps = (l.json && l.json.projects) || []
    if (!ps.length) throw new Error('云端没有作品')
    const pid = ps.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0].cloudProjectId
    const man = await cloud.manifest(pid)
    if (!man.ok || !man.json || !man.json.manifest) throw new Error(`读云端清单失败：${man.error || man.status}`)
    const entries = [...(man.json.manifest.objects || []), ...(man.json.manifest.assets || [])]
    const hashes = [...new Set(entries.map((e) => e && e.hash).filter((h) => typeof h === 'string' && h))]
    for (const h of hashes) {
      const o = await cloud.object(pid, h)
      if (o.ok && String(o.text || '').includes(ctx.mark)) {
        ctx.markHash = h
        ctx.cloudPid = pid
        return `第 ${man.json.revision} 版里找到了「${ctx.mark}」（对象 ${h.slice(0, 8)}…，共查 ${hashes.length} 个）`
      }
    }
    throw new Error(`第 ${man.json.revision} 版的 ${hashes.length} 个对象里都没有「${ctx.mark}」`)
  })

  step('13 制造真实冲突（模拟另一台设备写了新版本）', async () => {
    const r = await simulateRemoteCommit(cloud, ctx.cloudPid, '另一台设备改的')
    ctx.remoteMarker = r.marker
    ctx.revisionAfterRemote = r.revision
    return `云端 ${r.base} → ${r.revision} 版，正文对象 ${r.before.slice(0, 8)}… → ${r.hash.slice(0, 8)}…`
  })
}

module.exports = { registerSyncStepsCore }
