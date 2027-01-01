import { useState } from 'react'
import { Globe, Mic, Search } from 'lucide-react'
import CollapsibleSection from '@/components/common/CollapsibleSection'
import HelpPopover from '@/components/common/HelpPopover'
import { PAGE_DESCRIPTION_CLASS, PAGE_HEADER_STICKY_CLASS, PAGE_TITLE_CLASS } from '@/components/common/PageHeader'
import TranscribeSettings from '@/components/settings/TranscribeSettings'
import IllustrationConfigSection from '@/components/illustration/IllustrationConfigSection'
import AIConfigPanel from '@/components/settings/AIConfigPanel'
import AiModePolicySection from '@/components/settings/AiModePolicySection'
import AIWriterBudgetPanel from '@/components/settings/AIWriterBudgetPanel'
import SearchSettingsPanel from '@/components/settings/SearchSettingsPanel'
import AIPromptSettings from '@/components/settings/AIPromptSettings'
import NetworkProxyPanel from '@/components/settings/NetworkProxyPanel'
import AIUsagePanel from '@/components/settings/AIUsagePanel'
import SamplingGuardNotice from '@/components/settings/SamplingGuardNotice'

/**
 * 「模型设置」页签（2026-09-19 新增，老大要求）。
 *
 * 原先「模型配置 / 正文写作 AI 额度 / 联网检索」三块挤在「灵感启发」页顶部 ——
 * 那一页的定位是**灵感与创意**（随机取名、AI 续写、AI 辅助规划），
 * 而这三块是**全局设置**（配一次就不动了），两种东西混在一起，两边都不好找。
 * 所以把设置类整块搬到工作面板组，放在「写作面板」下、「使用指南」上。
 *
 * 本页第四块「AI 提示词」是把项目内置提示词摆到前台（可改、可存、可一键还原），
 * 见 AIPromptSettings.tsx。
 */
export default function ModelSettingsPanel() {
  // 模型配置改动后要让下方额度面板/提示词板块重新取一次数（它们读的是同一份配置）
  const [cfgVer, setCfgVer] = useState(0)
  // 顶部采样守护确认落盘后，也要通知下方 AIConfigPanel 同步重读 providers，防止旧状态覆写
  const [providersVer, setProvidersVer] = useState(0)

  return (
    <div className="w-full page-enter">
      <header className={`${PAGE_HEADER_STICKY_CLASS} mb-5`} data-guide="settings-header">
        <div className="flex items-center gap-2">
          <h1 className={PAGE_TITLE_CLASS}>模型设置</h1>
          <HelpPopover title="模型设置怎么用" width="24rem" size={14}>
            <p>先在「运行模式」选择调用方式。API 模式使用配置的模型。MCP 模式供外部客户端访问已授权的作品资料。Windows x64 桌面版可显示 ACP 模式，组件能否连接以 ACP 设置区的状态为准。便携版提供 API 和 MCP，网页版使用联网 API 模型。API / MCP / ACP 每次只生效一种。</p>
            <p className="mt-2">第 4 个页签「WCP 模式」是离线接力：不需要 API Key，把设定、角色与前文打包给 Gemini / Claude 网页版，再把回复粘回来。它不占上面三种模式的运行状态，可随时并存使用。</p>
            <p className="mt-2">API 模式下可设置模型、用途路由、语义检索与联网检索。正文写作 AI 额度控制单次带入的项目资料量。AI 提示词可按页面列出的功能编辑或还原。</p>
            <p className="mt-2">AI 消耗统计查看本机账本。网络代理按需设置。酒馆的额度与扮演协议在「酒馆模式 → 控制面板」设置。</p>
          </HelpPopover>
        </div>
        <p className={PAGE_DESCRIPTION_CLASS}>模型配置 · WCP 网页接力 · 消耗统计 · 网络代理 · 额度与提示词</p>
      </header>

      <div className="space-y-4">
        {/* 3.8.0 · M1-A：刚被端点拒绝过采样参数时，在最上方给出「一键写入配置」的确认入口 */}
        <SamplingGuardNotice onChanged={() => { setProvidersVer(v => v + 1); setCfgVer(v => v + 1) }} />

        {/* 模型配置（全局）：决定下面几块跟着谁走，所以放最上面 */}
        <div data-guide="settings-models" className="space-y-4">
          <AIConfigPanel refreshSignal={providersVer} onChange={() => setCfgVer(v => v + 1)} />
        </div>

        {/* 4.1.8：AI 功能模式（全部可用 / 仅辅助创作） */}
        <AiModePolicySection />

        {/* 3.7.0 · W7：语音转写（低频区默认收起） */}
        <CollapsibleSection
          prefKey="settings-transcribe-open"
          defaultOpen={false}
          title="语音转写"
          icon={<Mic size={14} />}
          summary="独立 BYOK 配置，不参与聊天模型列表"
          bodyClassName="p-3"
        >
          <TranscribeSettings />
        </CollapsibleSection>

        {/* 4.0 · Phase E：AI 插图工坊后端配置（不内置模型；本地模式仅回环） */}
        <IllustrationConfigSection />

        {/* 3.0 · W1-4：AI 消耗统计 */}
        <AIUsagePanel />

        {/* 网络代理（低频区默认收起） */}
        <CollapsibleSection
          prefKey="settings-proxy-open"
          defaultOpen={false}
          title="网络代理"
          icon={<Globe size={14} />}
          summary="内网网关 / 自建中转等统一出口按需开启，仅存本机"
          bodyClassName="p-3"
        >
          <NetworkProxyPanel />
        </CollapsibleSection>

        {/* 正文写作链路的额度总闸门 */}
        <AIWriterBudgetPanel refreshKey={cfgVer} />

        {/* 4.1.1：语料库已迁至「素材资料 → 语料库」页签（不再放在模型设置里） */}

        {/* 联网检索（低频区默认收起） */}
        <CollapsibleSection
          prefKey="settings-search-open"
          defaultOpen={false}
          title="联网检索"
          icon={<Search size={14} />}
          summary="全局配置，起草与补完全走它"
          bodyClassName="p-3"
        >
          <SearchSettingsPanel />
        </CollapsibleSection>

        {/* AI 提示词：各功能内置提示词的前台设置 */}
        <AIPromptSettings refreshKey={cfgVer} />
      </div>
    </div>
  )
}
