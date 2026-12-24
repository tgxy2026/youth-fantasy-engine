// ============ 手册内容 · 快速开始 ============
//
// 事实来源（2026-10-29 人工核对）：`ProjectHub.tsx` 的项目中心说明与按钮、
// `WelcomeWizard.tsx` 首启向导、`NovelEditor` 工具栏与底部状态栏、`AI_DISABLED_HINT` 文案。
// 🔴 只写作者真能看见的操作；不写实现细节，不把「建议」写成「必须」。
import type { HelpArticle } from '@/lib/help/types'

export const START_ARTICLES: HelpArticle[] = [
  {
    id: 'start-first-project',
    revision: 2,
    title: '第一次打开：新建、示范还是导入',
    summary: '选择新建、示范或导入；新建时可用轻量 / 标准 / 完整三档预设，之后仍可调整题材与功能。',
    aliases: ['新建项目', '怎么开始', '示范项目', '导入项目', '导入项目包', '选题材'],
    keywords: ['新建', '项目', '示范', '导入', '题材', '功能清单', '首启'],
    group: '快速开始',
    tabIds: ['dashboard'],
    availability: 'all',
    aiRequirement: 'none',
    sections: [
      {
        id: 'three-ways',
        heading: '三种开局方式',
        body: [
          '· 新建小说项目：只需要书名就能开工；先选「轻量码字 / 标准网文连载 / 完整世界引擎」三档预设，封面与其他信息随时可补。轻量 / 标准项目写到约 1 万字或 3 章后，写作面板会提示按需开启伏笔、时间脉络与人物关系。',
          '· 创建示范项目：确认后新建一份带卷章正文、设定、角色和伏笔的示例作品。体验完可在项目中心删除。',
          '· 导入项目包：选择之前导出的 .json 项目包（支持加密包），还原或合并更新全书内容。',
        ],
      },
      {
        id: 'project-shape',
        heading: '选择项目形态、题材与功能',
        body: [
          '新建时选完整项目或自定义项目。题材影响适用表单的说明与示例；自定义项目的功能清单决定可用页签。',
          '创建后可在项目中心的「编辑项目」改作品题材，也可调整自定义项目的功能清单。完整与自定义的项目形态在新建时选定。',
          '备份与恢复、全文检索、设定检索是全局基础设施，始终可用，不在功能清单里。',
        ],
      },
    ],
    related: ['start-first-chapter', 'start-import-project'],
    actions: [{ label: '打开写作面板', tabId: 'dashboard' }],
    verifiedAgainst: '3.9.0',
    reviewedAt: '2026-12-09',
  },
  {
    id: 'start-first-chapter',
    revision: 1,
    title: '写第一章：建章、写正文、确认保存',
    summary: '从空项目到第一段正文，以及底部那条状态栏每一段在说什么。',
    aliases: ['怎么写字', '新建章节', '自动保存', '保存状态'],
    keywords: ['正文', '章节', '新建', '保存', 'Ctrl+S', '状态栏', '字数'],
    group: '快速开始',
    tabIds: ['editor'],
    availability: 'all',
    aiRequirement: 'none',
    prerequisites: ['项目里至少有一个分卷；没有时左侧目录会给出建卷入口'],
    sections: [
      {
        id: 'create-chapter',
        heading: '先建卷，再建章',
        body: [
          '进「正文编辑」后，左侧是章节目录。空项目会先让你建卷，再在卷下建章；卷和章都能改名、拖动重排。',
          '建好章点进去就能写。上一章 / 下一章用工具栏的 ← → 切换（切章会先保存当前草稿）。',
        ],
      },
      {
        id: 'saving',
        heading: '保存：自动 + 手动两条路',
        body: [
          '正文默认自动保存；想立刻落盘按 Ctrl+S（macOS 用 Cmd+S），有未保存改动时保存按钮会变色提示。',
          '底部状态栏从左到右是：本章实时字数（点击徽章可直接切换「文字」或「文字+标点」口径）、单章目标字数进度（可内联设置 0–20000 字并与写作进度页联动）、今日码字量（标明 `(文字)`）、保存状态；右侧清晰区分「段落聚焦 / 打字机 / 专注布局」与听书开关、字号。',
          '保存状态分三种：「自动保存已开启」表示还没触发写入、「正在写入」表示正在落盘、「已保存」才是真的写完了。如果显示红字「未写入磁盘」，说明这次没写成，按提示重试。',
        ],
      },
    ],
    related: ['start-without-ai', 'faq-save-state'],
    actions: [{ label: '去正文编辑', tabId: 'editor' }],
    verifiedAgainst: '3.9.3',
    reviewedAt: '2026-12-13',
  },
  {
    id: 'start-without-ai',
    revision: 5,
    title: '不配模型也能用哪些功能',
    summary: '本地功能与 AI 增强的界线；哪些按钮在没配置模型时会变灰。',
    aliases: ['没模型能用吗', '不充值能用', '离线可用'],
    keywords: ['模型', '离线', '本地', '禁用', '灰色', '不联网'],
    group: '快速开始',
    tabIds: ['dashboard', 'model-settings'],
    availability: 'all',
    aiRequirement: 'none',
    sections: [
      {
        id: 'local-first',
        heading: '本地就能用的',
        body: [
          '手动填写和保存设定表、自定义字段、角色卡、角色小传、大纲、表格和图鉴无需模型。作品保存位置取决于当前使用的存储方式。',
          '编辑器里的排版与缩进、敏感词检测（本章）、本地错别字词库、版本历史（时光机）、回收站、全文检索、搜索替换（默认只搜不改，可选替换；本章或全书）、引用高亮、@ / [[ 实体补全、候选稿本地初检、听书校对（本机系统语音）、小黑屋、导出（TXT / Markdown / EPUB / DOCX / 平台粘贴版）都不依赖模型。',
          '项目详情里的「导出 HTML 设定百科」也是本地导出：单品静态 .html，离线可查，D 级与内部草稿字段不会带出。',
          '写作面板的统计、伏笔清点、时间脉络、写作进度也全部本地计算。',
        ],
      },
      {
        id: 'needs-model',
        heading: '需要模型的部分',
        body: [
          'API 模式下需要先在「模型设置」选择可用模型；网页版请添加联网模型。桌面安装版也可以改为连接 ACP Agent，两条通道任一就绪即可使用（投稿审核例外：它只在本机 / 局域网模型上运行）。',
          '支持 ACP 连接的桌面构建可使用 Antigravity 完成写作、审读与工具分析，具体入口见「外部 Agent 协作」；一键拆书、创意写作、情节画布与酒馆在 3.5.6 起也可走 ACP。',
        ],
      },
    ],
    related: ['start-first-chapter', 'agent-backend'],
    actions: [{ label: '打开模型设置', tabId: 'model-settings' }],
    verifiedAgainst: '3.9.0',
    reviewedAt: '2026-12-09',
  },
  {
    id: 'start-import-project',
    revision: 1,
    title: '备份、导入与恢复：三件事别搞混',
    summary: '单本书的备份、整库搬迁、自动备份恢复，各自在哪儿、能不能互换。',
    aliases: ['备份', '导出备份', '恢复', '搬迁', '换电脑'],
    keywords: ['备份', '导入', '恢复', '导出', 'json', '数据坞', '换设备'],
    group: '快速开始',
    tabIds: ['dashboard'],
    availability: 'all',
    aiRequirement: 'none',
    sections: [
      {
        id: 'three-kinds',
        heading: '三种「备份」不是一回事',
        body: [
          '· 单本书项目包：在项目中心点击「导出项目包」（如需密码加密请进「备份与恢复 → 导出项目包（可加密）」）；换设备还原或合并更新统一用「导入项目包」。',
          '· 数据坞导出：左下角「导出全部数据」用于备份当前存储区中的项目与设置。网页本机存储的知识库和语义索引位于独立存储，不在这份 JSON 中；敏感凭据和部分恢复进度也不会导出，请留意导出时的提示。',
          '· 自动备份：打开项目期间定时生成（桌面及便携每 5 分钟，网页每 15 分钟），每天首次打开另生成一份。可在「备份与恢复」查看保留上限及恢复历史版本。',
          '把单本书项目包拿去数据坞「导入数据文件」会被拒绝 —— 这是设计如此，不是文件坏了。',
        ],
      },
      {
        id: 'before-upgrade',
        heading: '升级或换设备之前',
        body: [
          '先导一份单本书项目包（或导出全部数据），再动数据。导出文件是纯文本 JSON，可以自己留档，也方便出问题时排查。',
        ],
      },
    ],
    related: ['start-first-project'],
    verifiedAgainst: '3.3.1',
    reviewedAt: '2026-10-29',
  },
]
