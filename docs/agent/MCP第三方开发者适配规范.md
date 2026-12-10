# 青春幻想引擎 MCP 第三方开发者适配规范

维护入口：本文为固定路径的当前文档，历史版本快照见 `docs/归档/`；维护方式见 [说明](README.md)。下列验证状态是标明日期的记录，不代表对未来未验证客户端的兼容性承诺。

状态：3.9.0 接口与协议说明，2026-12-09。本文描述当前实现及适配要求，不代表全部第三方客户端已逐一真机认证。正式工具与参数定义以正在连接的 `/mcp`、`/sse` 宿主或 stdio 桥返回的 `tools/list` 为准；资源与提示词以 `resources/list`、`resources/templates/list`、`prompts/list` 的实时返回为准；版本或能力变化时客户端应重新发现，不要只依赖静态文档。

## 1. 定位与边界

3.8.4 起，运行中的引擎宿主（桌面安装版主进程与便携版服务）统一通过**同一本机回环宿主与同一模式互斥闸**同时提供两种直连 HTTP 传输，并兼容保留命令行 **stdio JSON-RPC 桥**：

1. **Streamable HTTP（推荐，3.8.0 起、3.8.4 兼容加固）**：在 `http://127.0.0.1:<port>/mcp`（兼容末尾斜杠 `/mcp/`）挂载标准 MCP 端点。支持协议版本 `2025-06-18`、`2025-03-26`、`2024-11-05` 协商（未知请求版本优先按 `2025-06-18` 响应，客户端自行判断兼容性）、`Mcp-Session-Id` 会话维护（`initialize` 阶段容忍客户端携带过期/失效会话头并重建新会话）、JSON-RPC Batch、`OPTIONS` 预检及本机环回 `Origin`（`127.0.0.1` / `localhost` / `[::1]` 任意端口）CORS 放行；请求需携带 `Authorization: Bearer <token>`。
2. **遗留 HTTP+SSE（3.8.4 新增，兼容国内桌面 AI 工具与仅支持 SSE 的客户端）**：客户端以 `GET http://127.0.0.1:<port>/sse`（携带 `Authorization: Bearer <token>`）建立事件流，服务端立即推送 `event: endpoint\ndata: /messages?sessionId=<id>` 并每 25 秒发送 `: ping` 保活；后续 JSON-RPC 消息通过 `POST /messages?sessionId=<id>` 提交，HTTP 立即返回 `202`，真实应答通过 SSE `event: message` 推送。
3. **stdio JSON-RPC 桥（`resources/scripts/mcp/yfe-agent.mjs` / `scripts/mcp/yfe-agent.mjs`，当前桥版本 `0.1.4`）**：适用于仅支持本地子进程接入的客户端（如 Claude Desktop、旧版 CLI 封装等）。客户端以子进程启动桥完成 `initialize`、`notifications/initialized`、`tools/list`、`tools/call`，以及 `resources/*` 与 `prompts/*`，桥读取本机宿主配置后转发给运行中的引擎；桥支持 JSON-RPC Batch、`notifications/cancelled`、Windows 大小写路径判断及 `stdin` 关闭前排空在途请求。版本号以 `initialize` 返回的 `serverInfo.version` 为准。

另随包提供只读桥 `yfe-readonly.mjs`（同样支持 `data-v3` 分域目录 `manifest.json` + `shards/` + `wal/*.ndjson` 的原生只读拼装，不依赖旧版单文件 `youth-fantasy-engine-data.json`）：桌面随包只读桥可经宿主鉴权在 MCP 模式且已授权项目下读取实时库；便携/离线只读桥支持 `--portable-root` 或 `--data-file` 按保存快照读取。

3.9.0 起，MCP 服务与桥实现 **`ping`、`tools/list`、`tools/call`、`resources/list`、`resources/templates/list`、`resources/read`、`prompts/list`、`prompts/get`**，并接受 **`notifications/cancelled`**（以及兼容声明的 `notifications/initialized`）。`initialize` 的 `capabilities` 声明 `tools`、`resources: { listChanged: false }`、`prompts: { listChanged: false }`；**未实现** `Sampling`、`logging`、服务端工具 / 资源变更推送或协议层任务进度推送，客户端不要假定这些能力可用。参考：[MCP 传输规范（2025-06-18）](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)、[MCP 工具规范（2025-06-18）](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)、[MCP 资源规范](https://modelcontextprotocol.io/specification/2025-06-18/server/resources)。本项目尚未完成外部客户端全量官方认证。

## 2. 部署、端口与配置

桌面版与便携版需运行引擎并打开目标项目，先在「模型设置 → 运行模式」切换到 **MCP 模式**，再开启「Agent 连接」并按项目、动作或预设保存授权（网页版没有本机宿主进程，不提供 MCP 服务端）。

- **模式互斥**：API 模式与 MCP 模式互斥；引擎处于 API 模式时，宿主（含 `/mcp`、`/sse` 与 stdio 桥）对业务工具统一返回 `MODE_BLOCKED`，不会进入页面或写入账本；处于 MCP 模式时，引擎自身模型长任务会被互斥闸拒绝。详见 [模式设计](API与Agent互斥模式设计.md)。`yfe_host_info` 返回的 `available` / `enabled` 仅代表宿主可达与开关状态，是否允许执行业务须以 `value.connectionMode`（`phase` / `mode` / `busy` / `reason`）与 `value.note` 为准；收到 `MODE_BLOCKED` 应提示用户在引擎切回 MCP 模式。
- **端口与令牌稳定性（3.8.4）**：宿主配置保存在本机 `agent-host.json`（含随机连接令牌，严禁提交仓库、公开分享或嵌入提示词）。宿主会优先尝试上次端口（`lastPort`），初次默认从 `18765..18785` 区间择优绑定（占用时回退其他可用端口）；桌面端与便携端默认保持跨重启稳定的连接令牌（不再混入进程 PID），并可在设置面板通过「轮换令牌」主动作废旧令牌与现存 MCP 会话。
- **内置客户端模板与连通自检**：设置面板内置支持切换 **Streamable HTTP（`/mcp`）** 与 **HTTP+SSE（`/sse`）** 配置生成，内置模板覆盖 Trae IDE、Cherry Studio、CodeBuddy / WorkBuddy、通义灵码 / Qoder、百度文心快码 Comate、LobeChat、ChatBox、Dify、Cursor、Cline、Claude Desktop（stdio）及 Codex CLI，并支持一键授权预设、自动填入令牌及双端点连通自检。

通用 Streamable HTTP JSON 示例（客户端仅支持遗留 SSE 时将 `url` 改为 `/sse`、`type`/`transport` 按客户端要求设为 `sse`）：

```json
{
  "mcpServers": {
    "yfe": {
      "type": "streamable-http",
      "url": "http://127.0.0.1:18765/mcp",
      "headers": {
        "Authorization": "Bearer <你的本机连接令牌>"
      }
    }
  }
}
```

stdio 可写桥启动示例（桌面版优先使用设置页给出的 `--host-file`，便携版可用 `--portable-root <便携根目录>`）：

```json
{
  "mcpServers": {
    "yfe-agent": {
      "command": "node",
      "args": ["<桥脚本绝对路径>/yfe-agent.mjs", "--host-file", "<宿主配置绝对路径>/agent-host.json"]
    }
  }
}
```

stdio 协议要求：每条 JSON-RPC 消息 UTF-8 编码、单行换行分隔；`stdout` 只能输出协议消息，诊断信息在 `stderr`；路径含空格时须作为独立参数数组元素传递，不能拼成未经转义的 shell 字符串。`/mcp`、`/sse` 与 stdio 桥共享同一套 `inputSchema`：3.8.4 已将高危确认字段（`yfe_delete_inspiration`、`yfe_delete_map`、`yfe_import_world_pack`、`yfe_restore_project_backup` 的 `confirm`）规范为标准 `{ "type": "boolean" }`（运行期仍校验必须为 `true`），并为 `yfe_create_world_set` / `yfe_create_setting_card` 的 `fields` 补齐 `additionalProperties: { "type": "string" }`，兼容 OpenAI / Gemini / 国内模型函数调用的严格 JSON Schema 检查。

## 3. 工具目录与权限

`yfe_host_info` 返回宿主可达性、连接开关、当前运行模式（`connectionMode`）与作用域（从不回传令牌）；`yfe_list_projects` 列出项目与授权范围。以下只读工具均读取已保存数据，具体参数以 `tools/list` 的 `inputSchema` 为准：

| 范围 | 工具 |
| --- | --- |
| 项目、卷、章节 | `yfe_get_project`、`yfe_list_chapters`、`yfe_read_chapter` |
| 检查 | `yfe_check_chapter_words`、`yfe_check_chapter_typos`（辅助人工核对，并非平台规则保证） |
| 设定 | `yfe_list_setting_tabs`、`yfe_list_setting_cards`、`yfe_read_setting_card`、`yfe_list_world_sets` |
| 表单、表格 | `yfe_list_data_tabs`、`yfe_read_form`、`yfe_list_table_rows` |
| 资料 | `yfe_list_tavern_reports`、`yfe_read_tavern_report`、`yfe_list_chapter_snapshots`、`yfe_read_chapter_snapshot`、`yfe_list_world_packs`、`yfe_read_world_pack_table`、`yfe_list_project_backups` |
| 地图、画布、检索、灵感 | `yfe_list_maps`、`yfe_list_map_places`（含格子指纹）、`yfe_read_plot_canvas`（含指纹）、`yfe_search_project`、`yfe_list_inspirations` |
| 检查报告 | `yfe_list_check_reports`、`yfe_read_check_report` |
| 任务台账 | `yfe_list_agent_tasks`、`yfe_get_agent_task` |
| 回收站、预览 | `yfe_list_chapter_trash`、`yfe_preview_world_import`、`yfe_preview_backup_restore` |
| 状态 | `yfe_request_status`，按写入 `requestId` 查询账本状态 |

### MCP 资源与提示词（3.9.0）

资源只读，与工具共享同一套宿主开关、模式闸与项目授权；未开启连接返回 `HOST_DISABLED`，API 模式返回 `MODE_BLOCKED`，未授权项目返回 `SCOPE_DENIED`。只返回**当前打开且已授权**项目的数据，并排除 D 级（终结 / 弃用）、`__` 内部字段与疑似密钥字段；不返回宿主配置、令牌或本机路径。

| 资源 URI | 内容 |
| --- | --- |
| `yfe://projects` | 项目列表：概览、当前打开状态、已授权状态 |
| `yfe://project/{projectId}/bible` | 设定圣经：作品信息、分卷、世界 / 力量等表单、设定卡概览 |
| `yfe://project/{projectId}/characters` | 角色档案：角色卡字段与可见关系列 |
| `yfe://project/{projectId}/foreshadows` | 伏笔追踪：可见列与状态 |
| `yfe://project/{projectId}/chapter/{chapterId}` | 单个章节的已保存正文（过长时明确截断，并提示用 `yfe_read_chapter` 分段读取） |

`resources/read` 成功返回 `contents: [{ uri, mimeType: "text/markdown", text }]`。未知 URI 返回 JSON-RPC `-32002`；其它资源失败返回 `-32000`，`error.data.code` 保留 `HOST_DISABLED` / `MODE_BLOCKED` / `SCOPE_DENIED` / `NOT_FOUND` 等业务码。资源列表只枚举静态 URI，模板见 `resources/templates/list`。

`prompts/list` 提供四个提示词：`yfe_polish_deai`（去 AI 味润色）、`yfe_outline_deduce`（大纲推演）、`yfe_logic_audit`（逻辑审计）、`yfe_char_bio_extract`（角色小传提取）。`prompts/get` 接受可选 `projectId` / `chapterId`，只把它们拼进调用上下文，不读取或回传作品内容；未知提示词返回 JSON-RPC `-32602`。

### 长章节的分段读取

`yfe_read_chapter` 默认返回整章（旧客户端零改动）。长章节可传 `offset` / `limit`（字符位置与字符数，`limit` 上限 20000）分段读取；返回的 `value.range` 给出 `offset`、`returnedChars`、`totalChars`、`nextOffset`、`hasMore` 与 `version`。

- 续读使用上一段的 `nextOffset`；`hasMore=false` 时已读完，`nextOffset` 等于正文长度。
- 多段拼接时将第一段的 `version` 作为 `expectedVersion` 传入；版本变化会返回 `CONFLICT`，需重新读取而不要强行拼接。
- `yfe-readonly.mjs` 的 `yfe_read_chapter` 支持同一组参数与 `range` 字段；未传 `offset` 与 `limit` 时不附加 `range` 字段。

### 长清单的分页

`yfe_list_chapters`、`yfe_list_cards`、`yfe_list_table_rows` 在桌面只读桥中也支持 `offset` / `limit`（条目位置与条数，`limit` 上限 500）：不传时返回原样数组，传入后返回 `{ items, page }`；`offset` 超出总数会明确报错（含总数）。批量阅读设定建议先用清单分页定位，再逐条读取详情。

写操作默认关闭，必须由用户在引擎里针对目标项目保存授权（或选择一键预设）；未授权项目或动作一律拒绝：

| 动作 | 写入工具 |
| --- | --- |
| `setting:create` | `yfe_create_setting_card`、`yfe_create_world_set` |
| `setting:write` | `yfe_update_setting_card`、`yfe_set_world_set_active` |
| `form:write` | `yfe_update_form` |
| `table:create` / `table:write` | `yfe_create_table_row` / `yfe_update_table_row` |
| `volume:create` / `volume:write` | `yfe_create_volume` / `yfe_update_volume` |
| `chapter:create` | `yfe_create_chapter` |
| `chapter:write` | `yfe_append_chapter`、`yfe_replace_chapter`、`yfe_update_chapter_info` |
| `chapter:delete` | `yfe_delete_chapter` |
| `inspiration:write` | `yfe_add_inspiration`、`yfe_update_inspiration`、`yfe_delete_inspiration`（改/删需旧文本前置与 `confirm: true`） |
| `chapter:restore` | `yfe_restore_chapter` |
| `map:create` | `yfe_create_map`、`yfe_create_map_place` |
| `map:write` | `yfe_update_map`、`yfe_update_map_place_cells` |
| `map:delete` | `yfe_delete_map`（需 `confirm: true` + `expectedUpdatedAt`；有地点引用时拒绝） |
| `canvas:write` | `yfe_create_plot_card`、`yfe_update_plot_card`、`yfe_delete_plot_card`、`yfe_update_plot_connections`（均需 `expectedFingerprint`） |
| `world:read` / `world:write` | 跨项目来源需 `world:read`；引入用 `yfe_import_world_pack`（需预览结果 + `confirm: true`） |
| `backup:restore` | `yfe_restore_project_backup`（需预览结果 + `confirm: true`） |
| `report:write` | `yfe_save_check_report`（检查结果落库，作者可在「创作轨迹」回看） |
| `task:write` | `yfe_start_agent_task`、`yfe_update_agent_task`、`yfe_finish_agent_task`、`yfe_cancel_agent_task` |

世界包引入与备份恢复属于破坏性覆盖：须先调用对应 preview，原样带回 `requiredTabs` / `projectUpdatedAt` 并传 `confirm: true`；引擎会先创建并校验安全备份，世界包中途失败会尝试回滚，回滚不能确认时返回 `OUTCOME_UNKNOWN`。恢复备份后需重新打开项目。地图编辑或情节画布打开期间，对应领域写入会被拒绝。跨窗口 / 云同步仅做保守拒绝，不宣称原子 CAS。删除章节进入回收站并清理该章章节快照与章节台账（宿主的 `requestId` 幂等账本不受影响）。

外部 Agent 任务台账用于跨多次调用的长任务：`yfe_start_agent_task` 返回 `taskId`，后续凭 `expectedUpdatedAt` 更新进度；`yfe_cancel_agent_task` 属于协作式取消请求，需 Agent 读取后自行停止并标记为 `cancelled`。任务台账最多保留 50 条，优先淘汰已结束的最旧任务。

领域字段约定：
- **设定表只读 / 自动字段**：`yfe_list_data_tabs` 标注了 `readOnly` 与 `auto` 字段（典型如「编号」）。创建或修改时不要写只读字段（否则返回 `READ_ONLY_FIELD`）。
- **情节画布章节引用**：`yfe_create_plot_card` / `yfe_update_plot_card` 的 `chapter` 接受章节 ID 或唯一章节标题；`yfe_update_plot_card` 传空字符串清除引用；`yfe_read_plot_canvas` 每张卡额外返回 `chapterId`。
- **检查报告章号**：传 `chapterId` 时，`chapterNo` 由引擎按 `(卷序, 章序)` 派生，自由卷或未计号章返回 `0`，请勿手动覆盖。

## 4. 调用结果、版本和重试

`tools/call` 的 `result.content` 首个文本项为 JSON 字符串：成功为 `{ "ok": true, "value": ... }`，失败为 `{ "ok": false, "code": ..., "error": ..., "current"?: ... }` 且 MCP 置 `isError: true`。**全部工具（含 `yfe_host_info`、`yfe_request_status`）统一遵守该信封**：`yfe_host_info` 状态在 `value`；`yfe_request_status` 记录在 `value`（兼容保留 `request`）；同 `requestId` 成功重放时额外附带 `replayed: true` 与 `requestId`（HTTP `/mcp` 与 stdio 桥口径一致）。客户端必须同时检查 MCP `isError`、JSON 中的 `ok` / `code` 以及 JSON-RPC 错误字段，不得仅凭 HTTP 状态码或退出码判成功。

失败分两层：工具级失败（如 `CONFLICT`、`SCOPE_DENIED`、`NOT_FOUND`、`SAVE_FAILED`、`MODE_BLOCKED`）由引擎或宿主闸给出；传输/桥级失败由桥给出 `HOST_CONFIG_MISSING`、`HOST_CONFIG_INCOMPLETE`、`HOST_UNREACHABLE`、`HOST_BAD_RESPONSE`、`HOST_UNAUTHORIZED`、`HOST_DISABLED`、`UNKNOWN_TOOL`、`INVALID_ARGUMENT`、`HOST_ERROR`。`HOST_*` 表示调用尚未进入引擎业务；`OUTCOME_UNKNOWN`、`SAVE_FAILED`、状态 `unknown` 及超时必须先查询核对，不得直接当成「未执行」换新 `requestId` 重发。

每个写入请求必须传 `requestId`（8–64 位字母、数字、下划线或短横线）。相同工具与参数重试会重放成功结果并标记 `replayed: true`，同 `requestId` 改参复用会被拒绝。`yfe_request_status` **刻意豁免模式闸**：即使引擎切回 API 模式、其余业务工具返回 `MODE_BLOCKED`，仍可凭 `requestId` 核对上一笔写入结果。

**协议级取消（3.9.0）**：`notifications/cancelled` 的 `params.requestId` 指该请求的 JSON-RPC `id`（**不是**业务 `requestId`）。宿主收到后停止等待并**不再回包**；但已经进入页面 / 账本的写入仍会执行完毕并记录真实结果，**不会伪造回滚**。若客户端不确定写入是否已发生，仍应使用原业务 `requestId` 重试（幂等重放）或调用 `yfe_request_status` 核对。

修改章节前须先 `yfe_read_chapter` 并传入 `expectedUpdatedAt`；修改表单/表格/设定字段或分卷描述需带预期旧值；冲突或页面草稿保护拒写（`DRAFT_DIRTY`）时应重新读取并征求作者确认，不得盲目覆盖。

## 5. 最小验证与适配验收

在独立数据目录与合成项目上执行：

1. 启动引擎，分别验证 Streamable HTTP（`/mcp`）、遗留 HTTP+SSE（`/sse` + `/messages`）或 stdio 桥的 `initialize`（能力声明）、协议版本协商、`tools/list`、`resources/list`、`resources/read`、`prompts/get`、`yfe_host_info`、`yfe_list_projects`。
2. 校验未开启连接、未授权项目/动作、错误 Bearer 令牌与切回 API 模式（`MODE_BLOCKED`）时拒绝业务写入，同时验证切回 API 后 `yfe_request_status` 仍可核对账本。
3. 验证建章、写前快照、`replayed: true` 幂等重放、旧版本 `CONFLICT`、`confirm: true` 预览确认及 `data-v3` 分域只读读取。
4. 核对相关自动化测试集合：`tests/mcpStreamable.test.ts`（Streamable HTTP 与 HTTP+SSE 传输）、`tests/mcpResourcesPrompts.test.ts`（Resources / Prompts / 取消，三种传输）、`tests/agentHostServer.test.ts`（宿主状态、模式闸与故障注入）、`tests/agentHostEndToEnd.test.ts`（可写端到端链路）、`tests/mcpReadonlyBridge.test.ts`（只读桥含 `data-v3` 分域快照）及 `tests/agentBridgeConfig.test.ts`（12 类客户端模板与双端点校验）。真实第三方桌面客户端接入前，仍需按具体客户端版本做一次实机联调与日志留痕（注意脱敏令牌与作品正文）。

排查兼容问题时优先核查：引擎是否在运行且处于 MCP 模式、目标项目是否打开并已保存授权、传输协议是否选对（`/mcp` vs `/sse`）、Bearer 令牌是否与当前宿主一致（是否执行过轮换）、以及 `stdio` 下的 Node 可执行路径与宿主文件路径是否正确。核心实现与契约参见 `scripts/agent-host/core.mjs`、`scripts/mcp/yfe-agent.mjs`、`scripts/agent-host/readonly-tools.mjs`、`src/lib/agentHost/contract.ts` 与 `src/lib/agentHost/mcpClient.ts`。
