# 参与贡献

感谢愿意花时间改进青春幻想引擎。项目由个人维护，反馈和 PR 都会看，但回复不一定及时，请见谅。

## 反馈问题

- GitHub Issues 与 Gitee Issues 均可，两边都会看；
- 提交前先搜索是否已有相同问题；
- Bug 请附版本号、使用形态（桌面 / 便携 / 网页）、系统版本与复现步骤；
- 安全问题不要公开提交，见 [SECURITY.md](SECURITY.md)。

## 开发环境

- Node.js 20.19+ 或 22.13+（推荐 22 LTS，仓库带 `.nvmrc`）
- npm 10+
- Windows 桌面打包需要 Windows；便携版构建可在 macOS / Linux 上运行

```bash
npm install
npm run dev            # 浏览器调试：http://localhost:5199
npm run electron:dev   # 桌面壳调试（跨平台）
```

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | Vite 开发服务器（5199） |
| `npm run electron:dev` | 同时启动 Vite 与 Electron 桌面壳 |
| `npm run typecheck` | TypeScript 类型检查 |
| `npm run lint` | ESLint |
| `npm run check:syntax` | `server` / `scripts` / `electron` 的 Node 脚本语法检查 |
| `npm test` | 全量单测 |
| `npm run test:fast` | 只跑 A/B/C 三组快速单测 |
| `npm run test:server` | 服务端 / 协议自检（真实 HTTP 与临时目录） |
| `npm run verify` | typecheck + lint + 全量单测（提交前必跑） |
| `npm run build` | 前端生产构建 |
| `npm run release-check -- --source-only` | 发布前源码侧检查（需先构建 `dist/`） |
| `npm run build:desktop` | 打 Windows 安装包 |
| `npm run build:portable-pkg` | 打 Windows / macOS-Linux 便携包 |

提交前至少跑一次 `npm run verify`。全量单测目前依赖 Windows（含 PowerShell 文件锁用例）；CI 在 Windows 上跑 `verify + test:server`，在 Linux 上跑 `typecheck + lint + check:syntax + test:server + build + release-check`。macOS 本地可跑 typecheck / lint，但不在 CI 覆盖范围内。

## 代码与测试约定

- TypeScript + React，不要引入绕过类型检查的写法；
- 存储、迁移、同步相关改动必须附带回归测试，并说明对旧 `data-v3` 数据的影响；
- 不要提交用户数据、`data/`、`release/`、`.workbuddy/`、任何密钥或令牌；
- 界面改动尽量附截图或录屏；
- `docs/归档/` 保留历史记录，其中指向临时产物或旧路径的链接不作为失效门禁；门禁以源码注释引用和发布检查的 `--inuse` 结果为准。

## 提交信息

沿用仓库现有风格（Conventional Commits + 中文摘要）：

- `feat(scope): ...`
- `fix(scope): ...`
- `docs: ...`
- `test(scope): ...`
- `chore(release): ...`

一个提交只做一件事。

## Pull Request

- 从 `main` 切分支，保持改动聚焦；
- 按 PR 模板填写验证情况；
- 涉及存储格式的改动必须说明兼容性与回滚方式；
- 维护者可能会要求补充测试或拆分改动。

## AI 辅助代码政策

欢迎使用 AI 工具写代码，本项目自身也大量使用 AI 辅助开发。但请遵守：

1. 在 PR 中如实说明哪些部分由 AI 生成或辅助；
2. 提交者必须理解并能解释自己的改动，不能只贴生成结果；
3. 必须通过 `npm run verify`；存储 / 迁移改动还必须有回归测试；
4. AI 生成的代码同样以 MIT 协议贡献，不得包含来源不明或授权不兼容的代码；
5. 维护者有权拒绝无法维护、无法解释或明显未经验证的改动。

## 许可证

项目采用 MIT。提交 PR 即表示同意以 MIT 协议发布你的贡献。
