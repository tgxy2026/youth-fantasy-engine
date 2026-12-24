// ============ 手册内容 · 插图规格与 AI 生图提示词（3.9.5） ============
//
// 为什么要一篇独立文章：图片规格分散在四个模块的实现常量里
// （portraitSpec / imageAvatar / mapImage / atlas.image），作者看不到源码，
// 只能靠试错 —— 常见结果是「拿横图当立绘」「封面 2MB 直接把项目库撑大」。
// 本篇把数字与提示词集中到一处，并声明与实现同源，避免「说明书与软件不一致」。
import type { HelpArticle } from '@/lib/help/types'

export const IMAGE_SPEC_ARTICLES: HelpArticle[] = [
  {
    id: 'image-spec-guide',
    revision: 2,
    title: '插图规格与 AI 生图提示词',
    summary: '立绘、头像、图鉴主图、地图底图、项目封面各自该用什么比例与尺寸，附可直接复制的中英文生图提示词、常见返工原因，以及 AI 插图工坊的接入方式。',
    aliases: ['图片规格', '配图', '插图', '立绘尺寸', '头像尺寸', '封面尺寸', '生图提示词', 'AI 画图'],
    keywords: ['图片', '插图', '立绘', '头像', '图鉴', '地图底图', '封面', '比例', '尺寸', '像素', 'WebP', '体积', '提示词', '9:16', '1:1', '4:3', '2:3', '插图工坊', 'ComfyUI', 'SD WebUI', '生图'],
    group: '创作与维护',
    tabIds: ['char-main', 'geography', 'geography-map', 'dashboard'],
    availability: 'all',
    aiRequirement: 'none',
    sections: [
      {
        id: 'spec-overview',
        heading: '一页看懂：五个入口的规格',
        body: [
          '**角色立绘**（主要 / 次要 / NPC 角色卡、看板娘）：9:16 竖图，推荐 720×1280，PNG / JPG / WebP，原图 ≤8MB。上传后等比缩到 ≤512×910，**不裁切、不拉伸**；超过 200KB 会逐档降质。',
          '**头像**（酒馆角色卡、我的档案）：1:1 正方形，推荐 512×512，PNG / JPG / WebP / GIF，原图 ≤4MB。上传后**居中裁成方形**并压到 256×256；竖图会被裁掉左右两侧。',
          '**图鉴主图**（表格页的「图鉴」视图与条目详情）：4:3 横图，推荐 1024×768，PNG / JPG / WebP（**拒 SVG**），原图 ≤8MB。上传后最长边 ≤1024、保留透明、编码后 ≤200KB。',
          '**地图纯图展示**（地图编辑）：比例自由，沿地图形状即可，推荐长边 1600（如 1600×1000），PNG / JPG / WebP，原图 ≤16MB。上传后长边 ≤1600、保持原比例、体积 ≤800KB；上传后进入纯图片静态观赏模式（仅支持缩放与平移）。',
          '**项目封面**（项目中心卡片 / 项目详情「实体书封」/ 项目列表）：2:3 竖图，推荐 800×1200，JPG / WebP 最佳，原图 ≤2MB。⚠️ 这是**唯一不做压缩**的入口，2MB 原图会原样存进项目库，所以请自己先压到 300KB 以内。',
        ],
      },
      {
        id: 'portrait',
        heading: '角色立绘：9:16，先出全身再想构图',
        body: [
          '软件最终只保留 512×910（≈9:16），所以给 **720×1280** 最合适：正好按比例缩到目标尺寸，细节不浪费；给横图会在立绘位上下留白，给人像特写则会在卡片里显得空。',
          '英文提示词（可直接复制，把【】里替换成你的角色）：\nfull-body character illustration of 【a 17-year-old Chinese xianxia cultivator boy】, 【worn grey linen robe with dark teal sash, straw sandals】, 【short black hair, sharp dark eyes】, standing pose, front view, feet fully visible, hands relaxed, complete costume design, soft rim light, clean simple background, centered composition, vertical 9:16, high detail, no text, no watermark, no border',
          '中文提示词（即梦 / 通义万相 / 可灵等）：\n全身人物立绘，【年龄+性别+身份】，【服装配色】，【发型瞳色】，正面站姿，双脚完整入画，服装细节清晰，柔和轮廓光，纯色简约背景，竖构图 9:16，高细节，比例自然，无文字无水印无边框',
          '**参数**：Midjourney 加「--ar 9:16 --style raw」；SDXL / Flux 用 832×1472 或 768×1344。要抠图时让背景为纯白或纯灰再抠，比要求模型直接出透明底更稳。',
        ],
      },
      {
        id: 'avatar',
        heading: '头像：1:1，面部居中',
        body: [
          '头像显示为**圆形**，软件会居中裁成正方形再压到 256×256，所以构图时把脸放在正中、肩部留一点，别把关键信息放到四角。',
          '英文提示词：\nhead-and-shoulders portrait of 【character】, looking at the viewer, face centered and occupying 55-65% of the frame height, soft studio lighting, plain neutral background, gentle expression, square 1:1 composition, sharp focus on eyes, natural skin texture, no text, no watermark',
          '中文提示词：\n半身头像，【角色描述】，正面看向镜头，面部居中占画面 55-65%，柔和棚光，纯色背景，表情自然，方图 1:1，眼睛清晰，皮肤质感自然，无文字无水印',
          '给 512×512 就够（软件会压到 256），不必给 4K；GIF 会被转成静态图，动图只剩第一帧。',
        ],
      },
      {
        id: 'atlas',
        heading: '图鉴主图：4:3，卡片满、详情留白',
        body: [
          '图鉴卡片是 **4:3**、条目详情是 **16:9**，两处都是等比完整显示（不裁切）。给 4:3 时卡片正好铺满、详情左右留白；给 16:9 则卡片上下留白。所以**默认按 4:3 出图**。',
          '英文提示词：\nsingle 【creature / artifact / location】 concept illustration, centered, three-quarter view, clear silhouette, readable material and texture, soft directional light, subtle ground shadow, clean neutral background, horizontal 4:3 composition, painterly concept art, no text, no border',
          '中文提示词：\n单体【主体】概念设定图，居中，四分之三视角，轮廓清晰，材质细节可读，柔和方向光，地面淡投影，干净纯色背景，横构图 4:3，概念原画质感，无文字无边框',
          '要透明背景就导出 PNG 并保留透明通道 —— 软件会原样保留，不会填白底；图鉴明确拒绝 SVG（可执行内容有安全风险）。',
        ],
      },
      {
        id: 'map',
        heading: '地图底图：长边 1600，别在图里写地名',
        body: [
          '底图作为整块画布铺开，可滚轮缩放、拖动平移，比例按你世界的地图形状给即可。长边会被缩到 ≤1600，细节多的地图可以给 2048 再让它缩，比直接给 1600 更锐利。',
          '英文提示词：\ntop-down fantasy world map, hand-drawn ink and watercolor style, 【mountains to the north, river delta to the east, dense forest in the south】, parchment texture, muted jade and sepia palette, subtle contour lines, clean coastlines, no labels, no text, no compass, no legend, no border, horizontal composition',
          '中文提示词：\n俯视幻想世界地图，手绘水墨加淡彩风格，【地形描述】，羊皮纸质感，青玉与褐黄的低饱和配色，淡等高线，海岸线干净，无地名文字、无罗盘、无图例、无边框，横构图',
          '**别在图里画地名**：地名由「地理风物」表自动标注，图上带字会和标签重叠，缩放后糊成一团。',
        ],
      },
      {
        id: 'cover',
        heading: '项目封面：2:3，唯一不压缩的入口',
        body: [
          '封面在详情页显示为 200×300、列表里是 36×52，都是按 2:3 裁切填充，所以**按 2:3 出图**最贴合；其它比例会被裁边。',
          '英文提示词：\nvertical book cover illustration, 2:3, 【one lone cultivator standing before a shattered sword monument under a stormy sky】, cinematic composition, strong depth, limited palette (jade green, bone white, deep ink), calm negative space in the upper third, no text, no letters, no logo, no border',
          '中文提示词：\n竖版书籍封面插画，2:3，【核心画面】，电影感构图，层次纵深，限定配色（青玉、骨白、深墨），画面上三分之一留白，无文字、无字母、无 logo、无边框',
          '**体积要自己管**：手动上传入口不做压缩，2MB 原图 base64 后约 2.7MB 直接进库，项目一多库就沉。建议导出 800×1200、JPG/WebP、质量 80–85、控制在 300KB 内；经「AI 封面」应用时会强制居中裁成 2:3 → 800×1200 → ≤300KB（最低档仍超限则拒绝写入）。',
        ],
      },
      {
        id: 'pitfalls',
        heading: '四条硬规则与常见返工',
        body: [
          '**画面里不要出现文字**：书名、地名、标签都由软件排版，图里带字既重复又会被裁掉。**主体留 5–8% 安全边距**：不同设备缩放时不贴边。**透明要真透明**：导出 PNG 后用看图软件确认是透明格，而不是画上去的灰白方格。**格式优先级**：WebP 最小最好，透明用 PNG，照片感用 JPG。',
          '**常见返工**：立绘上下大片留白（给了横图）→ 按 9:16；头像只剩半张脸（竖图被裁方）→ 给 1:1 且面部居中；图鉴卡片上下留白（给了 16:9）→ 给 4:3；地图地名重影（图里带字）→ 底图不带字；项目库突然变大（封面没压）→ 封面 ≤300KB；提示「换一张或先缩小」（图鉴压到最小仍 >200KB）→ 自己先缩到长边 1024、质量 80。',
          '**同一角色多张图保持一致**：先用同一段角色描述与固定 seed 出一张定妆图；把发型 / 瞳色 / 服装主色写成固定英文短语，每次原样粘贴；支持参考图的工具（IP-Adapter、Midjourney「--cref」、即梦角色参考）用定妆图做参考；一次只改一个变量（改表情就别同时换服装）。',
        ],
      },
      {
        id: 'illustration-studio',
        heading: 'AI 插图工坊：把作者自己的出图后端接到五个槽位',
        body: [
          '软件**不内置模型与权重**，只把作者自己的后台接进来：到「模型设置 → 插图生成」选后端、填参数并保存，再把「当前后端」切到它；此后角色立绘、头像、图鉴主图、地图底图与项目封面的上传区旁会出现「AI 生成」按钮（未配置时置灰）。',
          '三个后端可选：**ComfyUI**（本地，填服务地址如 http://127.0.0.1:8188、粘贴 Save (API Format) 工作流 JSON，并填正向 / 负向 / 种子 / 宽高 / 参考图节点 id）、**SD WebUI / Forge**（/sdapi/v1/txt2img，可把已配置的 alwayson_scripts 参数 JSON 原样透传）、**OpenAI 兼容 Images API**（/images/generations；带参考图走 /images/edits）。',
          '**隐私模式**：本地模式（默认）只允许连接 127.0.0.1 / localhost / ::1，提示词与参考图不出本机；云端模式允许外部地址，发起前界面会明确显示发送目标。API Key 保存后加密进本机凭证仓（仅保留本机引用标识），不随云端同步、云盘文件同步与数据导出带走。',
          '**候选与应用**：生成结果先进「本次候选」，作者点「应用到某槽位」并确认后，才按该槽位既有规格压缩入库（封面额外走 800×1200 · ≤300KB 强制压缩件）；生成中可随时取消，失败会如实给出原因（鉴权 / 429 / 非法 JSON / 非图片 / 超限）。',
        ],
      },
    ],
    verifiedAgainst: '4.0',
    reviewedAt: '2026-12-16',
  },
]
