// ============ 手册内容 · 模型相关的常见问题（3.3.1 · P9 起） ============
//
// 从 `faq.ts` 拆出来的：那边已接近「纯字面量 ≤200 行」的结构闸上限（③-b），
// 与其继续往一个文件里塞，不如按主题分文件 —— 一处改模型口径时也只动这一个文件。
import type { HelpArticle } from '@/lib/help/types'

export const FAQ_MODEL_ARTICLES: HelpArticle[] = [
  {
    id: 'faq-web-local-model',
    revision: 1,
    title: '网页版能用本机的 Ollama / LM Studio 吗',
    summary: '不能。网页版（云端账号与游客模式）只接联网模型；本机模型请在桌面版或便携版里用。',
    aliases: ['网页版本地模型', '浏览器连 Ollama', '本机模型用不了', 'localhost 连不上'],
    keywords: ['网页版', '本机模型', '本地模型', 'Ollama', 'LM Studio', '局域网', '不支持', '联网模型'],
    group: '常见问题与任务教程',
    tabIds: ['model-settings'],
    availability: 'all',
    aiRequirement: 'none',
    sections: [
      {
        id: 'why',
        heading: '结论：网页版不支持连接本机模型',
        body: [
          '网页版（含云端账号模式与游客模式）**不连接**任何跑在本机或局域网里的模型服务：Ollama、LM Studio、LocalAI、自建的 OpenAI 兼容服务都算在内。',
          '这不是配置没填对，也不是模型名写错了 —— 浏览器对 127.0.0.1 与局域网地址的访问受安全策略、混合内容与端口限制影响，能不能连通取决于浏览器与网络环境，软件没法向你保证，所以网页版直接不给这条路。',
        ],
      },
      {
        id: 'what-happens',
        heading: '已经配好的本机模型会怎样',
        body: [
          '配置**不会被删除**：模型设置里仍然能看到那条配置，只是带上「网页版不支持」的琥珀色标记，「设为当前」与「测试」是灰的。',
          '「AI 用途路由」与语义检索的模型下拉里也不会列出它 —— 选了也用不上，索性不给选。',
          '所有 AI 功能在没有其它可用模型时，会明确告诉你「网页版不支持本机模型」，而不是让你对着「请求失败」猜原因。',
        ],
      },
      {
        id: 'how-to',
        heading: '网页版该用什么',
        body: [
          '用「模型设置 → 模型配置 → 添加联网模型」：硅基流动、DeepSeek、通义、智谱等平台，填接口地址与 API 密钥即可。',
          '确实要用本机模型（比如数据不想出本机），请打开桌面版或便携版：那边连接 127.0.0.1 是正常能力，模型配置是全局的一份，在桌面版里配好、回到网页版也不会被清掉。',
        ],
      },
    ],
    related: ['faq-model-gray', 'start-without-ai'],
    actions: [{ label: '打开模型设置', tabId: 'model-settings' }],
    verifiedAgainst: '3.3.1',
    reviewedAt: '2026-10-30',
  },
  {
    id: 'faq-multi-protocol',
    revision: 3,
    title: '怎么接入 Anthropic Claude / Google Gemini / OpenAI Responses',
    summary: '3.4.2 起模型配置可直接选这三家官方端点；地址、密钥、模型清单与结构化输出在这里说清。',
    aliases: ['Claude 配置', 'Gemini 配置', 'Responses 配置', 'x-api-key', 'x-goog-api-key', '多协议', '官方端点'],
    keywords: ['Anthropic', 'Claude', 'Gemini', 'Responses', 'x-api-key', 'x-goog-api-key', '结构化输出', '模型清单', 'embedding', 'CORS'],
    group: '常见问题与任务教程',
    tabIds: ['model-settings'],
    availability: 'all',
    aiRequirement: 'none',
    sections: [
      {
        id: 'choose',
        heading: '在模型配置里直接选官方端点',
        body: [
          '打开「模型设置 → 模型配置 → 添加联网模型」，平台预设里会多出 **Anthropic Claude**、**Google Gemini**、**OpenAI Responses** 三条。选中后地址会自动填好，密钥与模型名按下面填写即可。',
          '它们与原本的 OpenAI 兼容预设共用同一份模型配置；已有模型不会因为升级被改动，旧配置仍然按原协议工作。',
        ],
      },
      {
        id: 'anthropic',
        heading: 'Anthropic Claude',
        body: [
          '地址填 `https://api.anthropic.com`，接口是 `/v1/messages`。密钥填在「API 密钥（x-api-key）」；软件会自动带上版本头，不需要你手填。',
          '模型清单可以点「获取可用模型」自动拉取（`/v1/models`），也可以手动填写。已退役的模型不会列出来。',
          '结构化输出：先在「结构化输出能力」里确认该端点支持，之后 JSON schema 任务才会下发 `output_config.format`；默认不确认时只靠提示词约束，不会贸然下发。Anthropic 本版不提供 embedding 接口，语义索引请另选 Gemini / OpenAI / Ollama。',
        ],
      },
      {
        id: 'gemini',
        heading: 'Google Gemini',
        body: [
          '地址填 `https://generativelanguage.googleapis.com`，接口走 `generateContent`；流式走独立的 `streamGenerateContent` 端点。密钥填在「API 密钥（x-goog-api-key）」。',
          '模型清单可以自动拉取（`/v1beta/models`），只列出支持 `generateContent` 的模型。结构化输出确认后下发 `responseMimeType` 与 `responseJsonSchema`。',
          '语义索引可用 Gemini 的 `batchEmbedContents`：在「语义检索」里选同一个 Gemini 模型，嵌入模型名填类似 `gemini-embedding-001` 的名称即可。',
        ],
      },
      {
        id: 'responses',
        heading: 'OpenAI Responses',
        body: [
          '地址填 `https://api.openai.com/v1`，接口是 `/v1/responses`，密钥用 Bearer（与 OpenAI Chat Completions 同一份密钥）。它和「OpenAI」预设是两套格式，不要混选。',
          '结构化输出确认后下发 `text.format`；模型清单仍走 `/models`，语义索引仍走 `/embeddings`。',
        ],
      },
      {
        id: 'custom',
        heading: '自定义端点与远程 Ollama',
        body: [
          '编辑模型时，「接口协议」下拉可以手动指定线协议：自建 Anthropic 兼容网关、局域网里的远程 Ollama、或路径不标准的中转都能用。选平台预设时它会自动带好，一般不需要手动改。',
          '切换协议会清空已拉取的模型清单与该端点的「结构化输出能力」确认 —— 这两项都是针对**上一个**端点的结论，换协议后请重新获取 / 确认；接口地址、模型名与密钥不受影响。',
          '切换时「本地 / 联网」标记也会跟着复位：Ollama 原生视为本地（免密钥），三家官方协议一律按联网端点校验密钥，避免沿用上一条配置的免密钥判定。',
        ],
      },
      {
        id: 'degrade',
        heading: '参数被端点拒绝时会怎样',
        body: [
          '这三家协议都带**有限重试**：400 且错误明确指向采样参数（如推理系模型只接受默认温度）时，去掉该参数重发一次；指向结构化输出字段（`output_config` / `responseJsonSchema` / `text.format`）时，撤掉该字段重发一次。',
          '流式响应解析不出内容（部分中转的事件名不标准）时，会自动改用一次非流式请求，宁可多等一轮也不直接报错。',
          '模型名写错、密钥失效、额度不足、内容政策拦截这类问题**不会**重试 —— 撤参数救不回来，重发只会让你多付一次钱。',
          '每次逻辑调用最多发出 3 次实际请求，用尽即停，并在报错里写明「已发出 N 次请求」；需要严格单次调用的任务（如续写规划）不走这条降级。',
        ],
      },
      {
        id: 'web',
        heading: '网页版的限制',
        body: [
          '网页版是**浏览器直连厂商**：能不能用取决于厂商是否允许当前网站来源跨域（CORS），以及浏览器是否放行。本版没有新增服务端代理，因此**未通过 CORS 实测的协议不保证网页可用**。',
          '模型列表与编辑表单会给这类协议打上「网页未验证」标记，失败时报错也会写明可能是跨域被拦 —— 标记不代表被拒绝，也不代表可用，只代表本版没拿到结论。Anthropic 在网页版会额外带上官方要求的浏览器直连头，但能否成功仍取决于厂商与网络。',
          '密钥由你自己提供，在网页形态下浏览器可见；这是既有边界，本版没有改变。桌面版与便携版不受这条 CORS 限制。',
          '本版未接入 Amazon Bedrock 与厂商私有协议；接入前请以厂商当期官方文档为准。',
        ],
      },
    ],
    related: ['faq-web-local-model', 'faq-model-gray'],
    actions: [{ label: '打开模型设置', tabId: 'model-settings' }],
    verifiedAgainst: '3.4.2',
    reviewedAt: '2026-11-07',
  },
  {
    id: 'faq-model-smoke',
    revision: 1,
    title: '模型实战体检会花钱吗？结果能代表什么',
    summary: '体检用 2 个轻量用例真实调用模型，消耗真实 Token；指标只辅助选型，不做检测或降率承诺。',
    aliases: ['模型体检', '实战体检', 'TTFT', '吐字速度', '选模型'],
    keywords: ['模型', '体检', 'TTFT', 'Token', '费用', 'JSON', '套话', '选型'],
    group: '常见问题与任务教程',
    tabIds: ['model-settings'],
    availability: 'all',
    aiRequirement: 'model',
    prerequisites: ['至少在「模型设置」里配置一个可用模型'],
    sections: [
      {
        id: 'what-it-runs',
        heading: '它实际跑什么',
        body: [
          '在「模型设置 → 实战体检」里点开始，会用 2 个轻量开发集用例各调用一次模型：一段短续写与一次 JSON 结构化抽取。面板会显示首字延迟（TTFT）、总耗时、吐字速度、JSON 是否通过、设定关键词是否命中，以及套话词密度。',
          '这是真实模型调用，会消耗真实 Token，按你所用服务商的计费规则可能产生费用；每次开始前都会先说明。取消、超时或调用失败不会写入缓存，只有成功结果才会按端点与模型配置记下来，方便下次直接对比。',
        ],
      },
      {
        id: 'how-to-read',
        heading: '指标怎么用',
        body: [
          '这些数字只帮你判断「哪个模型适合续写、校对或结构化任务」，不是作品质量评分，也不承诺任何检测结果。模型、端点或关键参数变了，旧缓存不会复用。',
          '体检只读取内置开发集，不读取保留集；结果保存在本机，不上传。',
        ],
      },
    ],
    related: ['faq-multi-protocol', 'whats-new-390'],
    actions: [{ label: '打开模型设置', tabId: 'model-settings' }],
    verifiedAgainst: '3.9.0',
    reviewedAt: '2026-12-09',
  },
]
