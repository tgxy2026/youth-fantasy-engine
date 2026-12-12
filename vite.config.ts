import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
// 版本取自 package.json，避免标题/版本号写死导致升级后不一致
const appVersion = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version

/**
 * 每次启动 / 构建都不同的构建标识（版本号 + 启动时刻）。
 * 用途只有一个：让运行期能判断「HTML 外壳」与「JS 包」是不是同一次构建（手册混版本的证据）。
 */
const helpBuild = `${appVersion}+${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`

/**
 * 构建时间与构建标识（3.6.2 · 关于页显示「版本 · 构建时间 · 形态」）。
 *
 * 🔴 `__BUILD_ID__` 与「线上 BUILD_ID」不是同一件事，别混：
 *    - 这里的是**可注入的构建标识**，发版脚本可传 `YFE_BUILD_ID`，没传就留空（界面显示"未知"）；
 *    - 线上 `/BUILD_ID` 是 `server/deploy.sh` 在打包**前**用 `build_id()` 算出来、打包后
 *      又被远端 `mv` 出 dist 的核对凭据（`server/scripts/deploy.sh:71`）——
 *      它**不是公开端点**，线上 `curl /BUILD_ID` 得到 404 是设计如此。
 *    ⇒ 所以"网页版有新版本"不能靠 `/BUILD_ID` 判断（规划初稿的假设不成立），
 *      改用自建清单里的 `webBuildId`（见 src/lib/app/webVersionNotice.ts）。
 */
const buildTime = new Date().toISOString()
const buildId = (process.env.YFE_BUILD_ID || '').trim()

/**
 * ⚠️ dev 下 `define` 不会替换源码里的 `__APP_VERSION__`（2026-09-02 实测：vite dev 返回的
 * portable.ts 模块中该标识符**原样保留**，于是版本恒走 `typeof __APP_VERSION__ === 'undefined'`
 * 兜底分支，界面显示「开发版」）；而 `vite build` 会正常替换并常量折叠掉兜底。
 * 后果是对外文案（关于页「当前版本 vX.Y.Z」、侧栏、项目中心）在 dev 下无法核对。
 * 这里用一个极小的 transform 插件补上 dev 的替换，使 dev 与构建显示一致，
 * 且版本号仍只来自 package.json 一处（不必在 env.ts 里再硬编码一份）。
 */
function injectAppVersion(version: string, helpBuild: string, buildTime: string, buildId: string) {
  return {
    name: 'inject-app-version',
    transform(code: string, id: string) {
      const file = id.split('?')[0].replace(/\\/g, '/')
      // ⚠️ 3.0 目录整理（G3）把 env.ts 从 `src/lib/` 挪到 `src/lib/app/`，此处必须同步，
      // 否则 dev 下 `__APP_VERSION__` 不再被替换、对外文案退回「开发版」（静默，不报错）。
      if (file.endsWith('/src/lib/app/env.ts') && code.includes('__APP_VERSION__')) {
        return {
          code: code
            .replace(/__APP_VERSION__/g, JSON.stringify(version))
            // 3.6.2：dev 下 define 同样不替换，不补这里关于页会显示「未知」
            .replace(/__BUILD_TIME__/g, JSON.stringify(buildTime))
            .replace(/__BUILD_ID__/g, JSON.stringify(buildId)),
          map: null,
        }
      }
      /**
       * 手册构建标识（3.3.1 · P4）：dev 下 `define` 同样不替换，这里补上。
       * 🔴 为什么必须和 HTML 里的 `<meta>` 同时注入：只有两边都来自同一次构建，
       *    运行期比对才能发现「网页缓存了旧 HTML / 旧 chunk」这种真实的不一致。
       */
      if (file.endsWith('/src/lib/help/buildInfo.ts') && code.includes('__HELP_BUILD__')) {
        return { code: code.replace(/__HELP_BUILD__/g, JSON.stringify(helpBuild)), map: null }
      }
      return null
    },
  }
}

/**
 * 把手册构建标识写进 HTML —— 运行期拿它和 JS 包里的常量比对。
 *
 * 🔴 网页版更新后浏览器仍可能用旧的 index.html（强缓存 / CDN 边缘），此时外壳是旧构建、
 *    懒加载的 chunk 是新构建：手册目录、正文、索引就此混版本。规划 §4.4 要求这种情况
 *    **停止据此生成 AI 回答**并给出重新加载入口，所以必须有一个能被读到的不一致证据。
 */
function injectHelpBuildMeta(helpBuild: string): Plugin {
  return {
    name: 'inject-help-build-meta',
    transformIndexHtml(html: string) {
      return html.replace(
        '</title>',
        `</title>\n    <meta name="yfe-help-build" content="${helpBuild}" />`,
      )
    },
  }
}

/**
 * dev 下把 `127.0.0.1:5199` **归一化**到 `localhost:5199`。
 *
 * 【为什么需要它】浏览器只看「协议 + 主机名 + 端口」这三个字符串来判断是否同一个网站，
 * **不会**推断「localhost 和 127.0.0.1 是同一台机器」。于是同一个 server、同一个端口，
 * 却是两个 origin，而同源策略给每个 origin **各存一份 IndexedDB / localStorage**：
 * 在 127.0.0.1 注入的测试数据，回 localhost 预览时一份都看不到（实测代价）。
 * 这里把 127.0.0.1 的文档请求 302 到 localhost，从此只存在一个 origin、一份库。
 *
 * ⚠️ 只在 dev 生效（`configureServer`）；构建产物与 Electron 桌面版完全不受影响。
 * ⚠️ `configureServer` 里**直接** `use` 的是**前置**中间件（返回一个函数才是后置）——
 *    必须在 Vite 内部中间件之前拦下请求，否则 HTML 已经发出去了，重定向无从谈起。
 * ⚠️ 局域网 IP（手机调试）不受影响：只匹配 `127.0.0.1`。
 */
function normalizeDevHost(): Plugin {
  return {
    name: 'normalize-dev-host',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const host = String(req.headers.host || '')
        if (/^127\.0\.0\.1(:\d+)?$/.test(host)) {
          const port = host.includes(':') ? host.split(':')[1] : '5199'
          res.writeHead(302, { Location: `http://localhost:${port}${req.url || '/'}` })
          res.end()
          return
        }
        next()
      })
    },
  }
}

export default defineConfig(() => ({
  plugins: [react(), injectAppVersion(appVersion, helpBuild, buildTime, buildId), injectHelpBuildMeta(helpBuild), normalizeDevHost()],
  // 相对路径：桌面（Electron）版通过 file:// 加载 dist/index.html，绝对路径会解析到磁盘根目录
  // （对 dev server 无影响）
  // 路径别名 `@` → `src/`（2026-10-10 · 目录结构优化 G0）。
  // 【为什么加】目录整理要搬文件：相对路径下每搬一处都要重算「到每个被引者的路径」，
  //   而且**引用方**也得跟着改（那才是大头）。别名让「一个文件怎么 import」与它自己的位置无关，
  //   搬迁只需改「谁引用了它」这一侧，也消除了「相对路径算错」这整类错误。
  // 🔴 改别名须同步四处：本文件 resolve.alias ／ tsconfig.json 的 paths ／
  //   tests/build-test.mjs 的 esbuild alias ／ tests/importCycles.test.ts 的依赖图解析。
  //   （importCycles 原先**只认相对路径**，漏同步会让依赖图变空、闸「全绿但什么都没查」——
  //    它现有的 `totalEdges > 200` 自检会响亮报错，别再删那条。）
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  base: './',
  // Evidence folders contain copied build HTML; they are not application entries.
  // Fixtures can supply their own explicit entries when starting an isolated server.
  optimizeDeps: { entries: ['index.html'] },
  define: {
    // 版本号：dev 与构建统一取 package.json 真实版本号（唯一真源）。
    // 2026-09-02 前 dev 模式显示「开发版」（本意为避免反复改号），但副作用是对外文案
    // —— 关于页「当前版本 vX.Y.Z」、侧栏、项目中心、便携版标题 —— 在 dev 下全部核对不了，
    // 只能等到封装后才发现对不对。改回真实号，dev 即可直接核对对外文案。
    __APP_VERSION__: JSON.stringify(appVersion),
    // 手册构建标识：与 index.html 里的 <meta name="yfe-help-build"> 同源同值（见 injectHelpBuildMeta）
    __HELP_BUILD__: JSON.stringify(helpBuild),
    // 3.6.2：关于页展示「构建时间」；构建标识可由发版脚本经 YFE_BUILD_ID 传入（缺省空串 ⇒ 界面显示「未知」）
    __BUILD_TIME__: JSON.stringify(buildTime),
    __BUILD_ID__: JSON.stringify(buildId),
  },
  server: {
    port: 5199,
    host: true,
    // 交付物/产物目录不参与源码热更新监视：封装桌面版时 release/ 会凭空多出数千个
    // Chromium 解压文件，若不忽略会冲垮文件监视器（EBADF）导致 dev 服务器崩溃
    watch: {
      ignored: ['**/node_modules/**', '**/dist/**', '**/release/**', '**/.workbuddy/**']
    }
  },
  build: {
    // 把 react / react-dom 拆成独立厂商包，避免全部压进首屏主包触发 >500KB 警告；
    // 同时给一个略宽松的告警阈值作为兜底（告警本身不影响产物可用性）
    chunkSizeWarningLimit: 700,
    rolldownOptions: {
      output: {
        // Vite 8 / Rolldown 原生 codeSplitting.groups：按优先级与正则匹配拆包
        codeSplitting: {
          groups: [
            { name: 'react-vendor', test: /[\\/]node_modules[\\/](?:react|react-dom)[\\/]/, priority: 100 },
            { name: 'cm6-editor', test: /[\\/]node_modules[\\/](?:@codemirror|@lezer)[\\/]/, priority: 95 },
            { name: 'vendor-libs', test: /[\\/]node_modules[\\/](?:lucide-react|idb)[\\/]/, priority: 90 },
            { name: 'schema-tabs', test: /[\\/]src[\\/]lib[\\/]schemaTabs[\\/]/, priority: 80 },
            { name: 'sync-core', test: /[\\/]src[\\/]lib[\\/]sync[\\/]/, priority: 70 },
            { name: 'ai-tasks', test: /[\\/]src[\\/]lib[\\/]aiTasks[\\/]/, priority: 60 },
            { name: 'ai-context', test: /[\\/]src[\\/]lib[\\/]ai[\\/](?:aiContext|atlasContext|tableRender|aiDataSources)/, priority: 50 },
            // 3.9.0 收口：语义/候选两块体量已在 3.9.0 明显增长，单独成块把首屏主包压回 700 kB 以内
            { name: 'semantic-core', test: /[\\/]src[\\/]lib[\\/]semantic[\\/]/, priority: 45 },
            { name: 'revision-core', test: /[\\/]src[\\/]lib[\\/]revision[\\/]/, priority: 45 },
            { name: 'templates-core', test: /[\\/]src[\\/]lib[\\/]templates[\\/]/, priority: 45 },
            { name: 'schema-templates', test: /[\\/]src[\\/]lib[\\/]schemaTemplates[\\/]/, priority: 45 },
            { name: 'project-hub', test: /[\\/]src[\\/]components[\\/]app[\\/]ProjectHub/, priority: 45 },
            { name: 'workspace-sidebar', test: /[\\/]src[\\/]components[\\/]app[\\/](?:WorkspaceSidebar|Sidebar)/, priority: 45 },
            { name: 'agent-host', test: /[\\/]src[\\/]lib[\\/]agentHost[\\/]/, priority: 45 },
            { name: 'wcp-core', test: /[\\/]src[\\/]lib[\\/]wcp[\\/]/, priority: 45 },
            { name: 'ai-core-net', test: /[\\/]src[\\/]lib[\\/]aiCore[\\/]/, priority: 45 },
            { name: 'retrieval-core', test: /[\\/]src[\\/]lib[\\/]retrieval[\\/]/, priority: 45 },
            { name: 'settings-core', test: /[\\/]src[\\/]lib[\\/]settings[\\/]/, priority: 45 },
            { name: 'creative-core', test: /[\\/]src[\\/]lib[\\/]creative[\\/]/, priority: 45 },
            { name: 'storage-core', test: /[\\/]src[\\/]lib[\\/]storage[\\/]/, priority: 45 },
            { name: 'db-core', test: /[\\/]src[\\/]lib[\\/]db[\\/]/, priority: 45 },
            { name: 'help-core', test: /[\\/]src[\\/]lib[\\/]help[\\/]/, priority: 45 },
            { name: 'outline-core', test: /[\\/]src[\\/]lib[\\/]outline[\\/]/, priority: 45 },
            // 3.9.1 · 投稿广场提醒（游标差分 + SSE 客户端）单独成块：
            //   `stream.ts` 只在真要连流时 `import()`，游标差分（`updates.ts`）随角标一起加载；
            //   放进主包会把事件解析与重连状态机塞进首屏（主包 ≤695 kB 的硬约束）。
            { name: 'community-notify', test: /[\\/]src[\\/]lib[\\/]community[\\/](?:stream|updates)/, priority: 35 },
            { name: 'ai-core', test: /[\\/]src[\\/]lib[\\/]ai[\\/]/, priority: 40 },
          ],
        },
      },
    },
  },
}))
