// ============ 投稿广场 · 实时推送客户端（3.9.1 · 方案 B）============
//
// 分两层验：
//   ① **纯函数**（退避序列 / 失败分类 / SSE 帧切分）—— 这些错了就是"重连风暴"或"跨 chunk 丢事件"；
//   ② **静态契约**（直接读源码文本）—— 本仓库没有 DOM 渲染器（`build-test.mjs` 跑纯 node），
//      所以"EventSource 不能设自定义头""桌面必须走受限 cloud:token"这类**平台约束**
//      只能用源码断言钉住。它们不是形式主义：这几条恰恰是最容易被"顺手加个 header"改坏的。
import fs from 'node:fs'
import path from 'node:path'
import { classifyStreamFailure, nextRetryMs, parseSseFrames } from '@/lib/community/stream'

let pass = 0, fail = 0
function ok(name: string, cond: boolean, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

console.log('\n—— communityStream 用例开始 ——')

// ---- ① 退避序列 ----
{
  ok('① 首次重连 1s', nextRetryMs(0) === 1000)
  ok('① 依次 2s / 5s / 15s / 30s', nextRetryMs(1) === 2000 && nextRetryMs(2) === 5000 && nextRetryMs(3) === 15000 && nextRetryMs(4) === 30000)
  ok('① 有上限（第 20 次仍是 30s，不会变成几分钟的重连风暴）', nextRetryMs(20) === 30000)
  ok('① 脏输入不产生 0 秒重连', nextRetryMs(-5) === 1000 && nextRetryMs(Number.NaN) === 1000)
}

// ---- ② 失败分类 ----
{
  ok('② 401/403 ⇒ 停流（会话失效，重试只会一直 401）',
    classifyStreamFailure(401) === 'stop' && classifyStreamFailure(403) === 'stop')
  ok('② STREAM_FULL / STREAM_DISABLED ⇒ 退化轮询',
    classifyStreamFailure(503, 'STREAM_FULL') === 'degrade' && classifyStreamFailure(503, 'STREAM_DISABLED') === 'degrade')
  ok('② 503 无码（进程重启中）也退化', classifyStreamFailure(503) === 'degrade')
  ok('② 旧服务端 404 ⇒ 退化（不当网络故障反复重试）', classifyStreamFailure(404) === 'degrade')
  ok('② 502 / 超时 / 断网（status 0）⇒ 按退避重连',
    classifyStreamFailure(502) === 'retry' && classifyStreamFailure(0) === 'retry')
}

// ---- ③ SSE 帧切分 ----
{
  const one = parseSseFrames('event: hello\ndata: {"publishedCount":3,"heartbeatMs":25000}\n\n')
  ok('③ 单帧解析出事件名与 JSON', one.frames.length === 1 && one.frames[0].name === 'hello'
    && (one.frames[0].data as { publishedCount: number }).publishedCount === 3)
  ok('③ 完整帧之后没有残留', one.rest === '')

  const hb = parseSseFrames(':hb\n\n:hb\n\n')
  ok('③ 心跳注释行不产生事件（否则客户端会解析失败）', hb.frames.length === 0 && hb.rest === '')

  const partial = parseSseFrames('event: hello\ndata: {"a":1}\n\nevent: post.published\ndata: {"id":"p1"')
  ok('③ 跨 chunk 的半帧留作 rest，不丢事件', partial.frames.length === 1 && partial.frames[0].name === 'hello')
  ok('③ rest 原样保留（下一块拼上就能解析）', partial.rest.startsWith('event: post.published'))

  const split = parseSseFrames(`${partial.rest}}\n\n`)
  ok('③ 拼上尾巴后能完整解析第二个事件',
    split.frames.length === 1 && split.frames[0].name === 'post.published'
    && (split.frames[0].data as { id: string }).id === 'p1')

  const bad = parseSseFrames('event: mine.vote\ndata: not-json\n\n')
  ok('③ 坏 JSON 退化成字符串而不是抛异常', bad.frames.length === 1 && bad.frames[0].data === 'not-json')

  const noData = parseSseFrames('event: ping\n\n')
  ok('③ 没有 data 的帧被丢弃', noData.frames.length === 0)
}

// ---- ④ 静态契约：网页不能设自定义头，桌面必须走受限 ref ----
{
  const src = read('src/lib/community/stream.ts')
  ok('④ 网页分支用原生 EventSource', /new EventSource\(/.test(src))
  // 注：源码注释里**允许**提到这个名字（讲的是"为什么不能带它"），
  // 这里禁的是把它当成请求头键写进代码（`'X-YFE-Account-Context':`）。
  ok('④ 🔴 不试图给 EventSource 设自定义头（规范不允许，设了也静默无效）',
    !/EventSource\([^)]*headers/i.test(src) && !/['"]X-YFE-Account-Context['"]\s*:/.test(src))
  ok('④ 桌面分支复用 3.8.0 的 streamStart 通道（不新建 IPC）', /streamStart/.test(src) && /net\(|electronNet/.test(src))
  ok('④ 桌面用唯一受限 ref cloud:token', /secretRef: 'cloud:token'/.test(src))
  ok('④ 桌面不再要求令牌原文（渲染层拿不到）', !/Bearer \$\{/.test(src))
  ok('④ 停止时取消在途请求（streamCancel）', /streamCancel/.test(src))
  ok('④ 有 60 秒静默判死（桌面通道能看到原始字节）', /DEAD_AFTER_MS/.test(src))
  ok('④ 降级后 10 分钟再试，而不是 30 秒无限重连', /DEGRADE_RETRY_MS = 10 \* 60 \* 1000/.test(src))
}

// ---- ⑤ 静态契约：流客户端必须单独 chunk（不进首屏主包） ----
{
  const badge = read('src/lib/community/badgeStore.ts')
  const vite = read('vite.config.ts')
  ok('⑤ 流客户端是动态 import（只在真要连流时加载）', /import\('@\/lib\/community\/stream'\)/.test(badge))
  ok('⑤ vite 里给它单独成块（community-notify）', /name: 'community-notify'/.test(vite))
  ok('⑤ 角标数字只由绝对值差分得出（事件不参与累加）',
    /diffBadges\(/.test(badge) && /onPublished: \(\) => \{ requestEventPoll\(\) \}/.test(badge))
  ok('⑤ 会话失效时停流并置 needsReload（不无限重试）', /onAuthLost[\s\S]{0,120}needsReload/.test(badge))
}

// ---- ⑥ 静态契约：服务端必须主动断流（网页版换号的唯一隔离手段） ----
{
  const auth = read('server/lib/authApi.mjs')
  const index = read('server/index.mjs')
  ok('⑥ 退出登录会掐断该账号的 SSE', /revokeStream\(chkOut\.user\.id\)/.test(auth))
  ok('⑥ 撤销会话（含「退出其他设备」）也会掐断', (auth.match(/revokeStream\(user\.id\)/g) || []).length >= 2)
  ok('⑥ 静态 /logout 与入口回调都接到 hub.revoke',
    /streamHub\.revoke\(chkOut\.user\.id\)/.test(index) && /revokeStream: \(uid\) =>/.test(index))
  ok('⑥ 进程退出前广播 close 再关服务', /streamHub\.close\(\)/.test(index))
}

console.log(`\ncommunityStream: ${pass} passed, ${fail} failed`)
if (fail) process.exitCode = 1
