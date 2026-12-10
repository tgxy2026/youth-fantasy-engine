import type { HelpArticle } from '@/lib/help/types'

export const AGENT_BACKEND_ARTICLES: HelpArticle[] = [{
  id: 'agent-backend', revision: 13,
  title: '外部 Agent 协作：MCP 服务、只读资源 / 提示词与桌面 ACP',
  summary: '配置外部 MCP 客户端的 Streamable HTTP / HTTP+SSE 与 stdio 桥连接，读取标准只读资源与内置提示词，了解 API、MCP、ACP 和 WCP 的使用范围。',
  aliases: ['Agent 后端', '只读数据桥', 'MCP', 'SSE', 'Streamable HTTP', 'MCP 资源', 'Prompts', 'Agent 写作', '创建设定', '录入正文', '互斥模式'],
  keywords: ['Agent', 'MCP', 'SSE', 'ACP', 'Resources', 'Prompts', 'yfe://', '取消', 'Antigravity', 'Trae', 'Cherry Studio', 'CodeBuddy', '通义灵码', '文心快码', 'LobeChat', 'ChatBox', 'Dify', '只读', '写入', '授权', '桌面版', '便携版', '数据桥', '互斥', 'API 模式', '检查报告', '任务台账'],
  group: '模型与 AI', tabIds: ['model-settings'], availability: 'all', aiRequirement: 'none',
  sections: [
    { id: 'status', heading: '当前可用范围', body: [
      '「模型设置 → 运行模式」一次只启用一种在线模式。API 模式使用引擎自带的模型配置；MCP 模式面向外部客户端（如 Cursor、Trae、Cherry Studio、CodeBuddy、通义灵码、文心快码、Cline、Claude Desktop、Codex 等）；Windows x64 桌面安装版还提供 ACP 模式；WCP 网页资料包则可随时并行使用。',
      '切换模式前会先等待在途任务结束。连接模式显示「不可用」时，按界面提示确认没有其他引擎实例和未结束任务，再使用「安全恢复到 API 模式」。',
      '进入 MCP 模式并开启连接、对目标项目授权后，外部 Agent 可以按授权读取已保存资料，或执行建卡 / 增改世界设定、新建与修改章节正文、删章到回收站、管理灵感夹、落库检查报告以及登记任务台账进度。写入默认关闭，未勾选或未由预设授权的项目与动作一律拒绝；网页版没有本机宿主进程，仅使用 API / WCP。',
    ] },
    { id: 'connect', heading: '方式一：本机 MCP 服务端（推荐，Streamable HTTP / HTTP+SSE）', body: [
      '3.8.4 起推荐直接通过本地 HTTP 端点连接运行中的引擎（支持桌面版与便携版）：宿主在本机回环地址优先复用稳定端口（默认区间 18765~18785），在同一端口同时挂载标准 **Streamable HTTP**（`/mcp`）与兼容旧版 / 国内客户端的 **HTTP+SSE**（`/sse` + `/messages`）。',
      '在「模型设置 → 运行模式 → MCP 模式」里，先对当前项目选择 4 档授权预设之一（或自定义勾选具体权限，在 MCP 模式下点预设会自动开启连接并保存），再点「自动填入令牌」把本机 Bearer 令牌填入模板；如曾泄露过配置，随时点「轮换令牌」可立即作废旧令牌与现存会话。',
      '面板支持切换 **Streamable HTTP（/mcp）** 与 **HTTP+SSE（/sse）**，内置 Trae IDE、Cherry Studio、CodeBuddy / WorkBuddy、通义灵码 / Qoder、百度文心快码 Comate、LobeChat、ChatBox、Dify、Cursor、Cline、Claude Desktop 与 Codex CLI 配置模板。复制配置前可先点「连通自检」，确认 `/mcp` 与 `/sse` 均已就绪。',
    ] },
    { id: 'resources', heading: '标准只读资源与内置提示词（Resources / Prompts）', body: [
      'MCP 客户端除工具外还可直接读取标准资源：`yfe://projects`、`yfe://project/{id}/bible`（设定百科）、`yfe://project/{id}/characters`、`yfe://project/{id}/foreshadows` 与 `yfe://project/{id}/chapter/{cid}`。资源与工具走同一套运行模式与项目授权校验，并强制过滤 D 级（终结 / 弃用）与 `__` 内部草稿字段；单章正文过长时会提示用 `yfe_read_chapter` 分段读取。',
      '内置提示词面板提供 `yfe_polish_deai`（去 AI 味润色）、`yfe_outline_deduce`（细纲因果推演）、`yfe_logic_audit`（逻辑找茬）与 `yfe_char_bio_extract`（人物小传里程碑提取）。提示词本身只给工作流约束、不直接读取作品数据，由 Agent 再用 `yfe_*` 工具读取已保存内容。',
      '在途请求支持 MCP 协议级取消（`notifications/cancelled`），取消后不会把迟到的结果写回项目。',
    ] },
    { id: 'stdio', heading: '方式二：stdio 命令行桥（写入桥与只读文件桥）', body: [
      '对于不支持直连 HTTP 端点、只能通过本地命令行子进程接入的客户端（如 Claude Desktop），可继续使用随包提供的 Node.js stdio 桥。',
      '可写桥脚本位于 `resources/scripts/mcp/yfe-agent.mjs`（桌面版）或 `scripts/mcp/yfe-agent.mjs`（便携版）。桌面版用 `--host-file` 指向设置页显示的 `agent-host.json`，便携版可用 `--portable-root` 指向便携根目录；写入依然走运行中的引擎转发与授权校验，不会直接改动磁盘数据文件。',
      '独立只读数据桥位于 `resources/scripts/mcp/yfe-readonly.mjs`（或便携版 `scripts/mcp/yfe-readonly.mjs`）。3.8.4 起，离线/便携只读桥已支持直接只读拼装 `data-v3` 分域库（`manifest.json`、`shards/`、`wal/*.ndjson`），无旧版单文件也能正常读取；桌面实时只读桥则会经运行宿主与授权校验后读取当前实时库。',
    ] },
    { id: 'safety', heading: '写入规则与保护', body: [
      '每个写请求必须带 `requestId`（8~64 位字母、数字、下划线或短横线）；相同 `requestId` 重试不会重复建卡或重复追加，成功重放会带回 `replayed: true`。宿主账本会记录成功、失败、处理中或「结果不明」。收到「结果不明」或 `SAVE_FAILED` 时请先在引擎或通过 `yfe_request_status` 核对，切勿换新 ID 盲目重发。即使切回 API 模式，`yfe_request_status` 仍可用于核对历史写入状态。',
      '修改设定卡 / 表单 / 设定表 / 分卷 / 章节正文时，需要提供读取时的旧值或 `expectedUpdatedAt` 作为并发版本条件；版本不符或编辑器存在未保存草稿时一律拒绝覆盖。每次有效写入都会留下写前快照，可在面板下方的调用审计时间线里查看或一键回滚。',
      '地图与地点、地图格子、情节画布卡片与连线、世界包引入、备份恢复、回收站恢复均要求先预览、再带 `confirm: true` 执行：地图删除会检查地点引用；世界包引入与备份恢复会先创建并校验安全备份，备份恢复后需要重新打开项目。打开地图编辑或情节画布页面时，Agent 对该领域的写入会被拒绝。删除章节进入回收站时会清理该章的章节快照与章节台账，但不影响宿主的 `requestId` 幂等账本。',
      '外部 Agent 任务台账用于全书审读、逐章改写这类跨多次调用的任务：进度持久化在项目里，断线重连后可继续；「取消」属于协作式请求，需 Agent 读取后自行停止并标为已取消。检查报告落库保存结构化发现，不替代引擎自带的词语 / 错字检查。',
      '酒馆推演与创作 / 检查类 AI 长任务在 MCP 模式下不可用（会被运行模式互斥闸拦截），需要时先在「模型设置」切回 API 模式。',
    ] },
    { id: 'limits', heading: '数据范围与限制', body: [
      '无论 HTTP 端点还是 stdio 只读桥，都只按项目作用域与白名单字段读取已保存到本地库的作品、章节、设定与灵感（请先在引擎保存修改）；模型 API 密钥、备份内部结构与敏感凭证绝不对外暴露。',
      '配置模板与 `agent-host.json` 中包含本机连接令牌，请勿分享给他人或提交到 Git 仓库。',
      '长资料支持按需分页：单章正文可传 `offset` / `limit` 分段读取（附 `nextOffset` 与内容版本）；章节、设定卡、表格行三个清单也支持按条分页（每次最多 500 条）。不传分页参数时返回格式与旧版完全兼容。',
    ] },
    { id: 'acp', heading: '桌面 ACP：写作与审读', body: [
      'ACP 模式由引擎连接「ACP Agent」列表中的 Antigravity 或兼容的标准本地 ACP CLI。显示「当前构建尚未启用」时，请切回 API 模式。Antigravity 登录与会话状态不跨进程保存，重启应用后点一次「连接已有会话」即可继续。',
      '运行方式默认「以当前 Windows 用户运行」（也可在桌面安装包中按需启用 Windows 隔离运行），Agent 及其子进程会具有对应账户权限，请只连接你信任的官方 Agent 或 CLI。',
      '接入 ACP 后可直接用于续写、润色、伴写、检查（OOC / 连续性 / 逻辑校对 / 术语 / 健康诊断）、设定补登、章后整理、拆书以及酒馆推演等结构化与文本任务；结构化输出由引擎逐项校验，不合格直接报错，不会悄悄改用 API 模型。',
      '单次生成最长等待 5 分钟；单个请求文本上限 256 KiB。ACP 模式下的联网检索仍由引擎自身搜索接口发出后再交给 Agent 归纳；投稿审核因隐私与合规要求，在 ACP 模式下会提醒切回 API 本机模型处理；语义检索缺少嵌入通道时会自动降级为本地关键词匹配，切回 API 模式可重建语义索引。',
    ] },
  ],
  related: ['faq-multi-protocol', 'jiewenji-modes'], actions: [{ label: '打开模型设置', tabId: 'model-settings' }],
  verifiedAgainst: '3.9.0', reviewedAt: '2026-12-09',
}]
