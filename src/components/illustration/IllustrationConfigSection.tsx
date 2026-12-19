/**
 * 插图生成设置区段（4.0 · Phase E，F-02 分段页签收口）
 *
 * 隐私模式（默认本地：只连回环）+ 三后端横向分段页签（点击直接设为当前后端，去掉重复下拉）+ 单后端表单 + 保存。
 */
import { useEffect, useState } from 'react'
import Panel from '@/components/common/Panel'
import { Button } from '@/components/common/Button'
import HelpPopover from '@/components/common/HelpPopover'
import { showToast } from '@/components/dialogs/dialogs'
import IllustrationBackendFields from '@/components/illustration/IllustrationBackendFields'
import {
  EMPTY_ILLUSTRATION_CONFIG, backendLabel, backendReason, illustrationReady,
  loadIllustrationConfig, normalizeIllustrationConfig, saveIllustrationConfig,
} from '@/lib/illustration/config'
import type { IllustrationBackendKind, IllustrationConfig } from '@/lib/illustration/types'

const KINDS: IllustrationBackendKind[] = ['comfyui', 'sdwebui', 'openai']

export default function IllustrationConfigSection() {
  const [cfg, setCfg] = useState<IllustrationConfig>(() => normalizeIllustrationConfig(EMPTY_ILLUSTRATION_CONFIG))
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let alive = true
    void loadIllustrationConfig().then(c => { if (alive) { setCfg(c); setLoaded(true) } }).catch(() => { if (alive) setLoaded(true) })
    return () => { alive = false }
  }, [])

  const ready = illustrationReady(cfg)
  const shownKind: IllustrationBackendKind = cfg.activeBackend || 'comfyui'
  const save = async () => {
    if (saving) return
    setSaving(true)
    try {
      const saved = await saveIllustrationConfig(cfg)
      setCfg(saved)
      const r = illustrationReady(saved)
      showToast(r.ok ? `插图配置已保存：当前后端 ${backendLabel(r.kind!)}` : `已保存，但当前后端还不可用：${r.reason}`, r.ok ? 'success' : 'info')
    } catch (e) {
      showToast(e instanceof Error ? e.message : '插图配置保存失败', 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Panel data-guide="settings-illustration" className="!p-4 md:!p-5">
      <div className="flex items-center gap-2 mb-1 flex-wrap">
        <h2 className="text-13 font-semibold text-ink-100">插图生成（AI 插图工坊）</h2>
        <span className={`text-10 px-1.5 py-0.5 rounded border ${ready.ok ? 'border-success/30 text-success bg-success/10' : 'border-ink-600 text-ink-400 bg-ink-800'}`}>
          {ready.ok ? `已就绪 · ${backendLabel(ready.kind!)}` : '未配置'}
        </span>
        <HelpPopover title="插图生成怎么用" width="23rem">
          {'为角色立绘 / 头像 / 图鉴主图 / 地图底图 / 项目封面接入 AI 出图（工坊不内置模型）。\n\n'
            + '· 三个后端可选：ComfyUI（本地，导入 API 格式工作流并填节点 id）、SD WebUI（/sdapi/v1/txt2img，可透传 alwayson_scripts）、OpenAI 兼容 Images API（文生图 / 带参考图走 /images/edits）；\n'
            + '· 本地模式（默认）：只允许连接 127.0.0.1 / localhost / ::1，提示词与参考图不出本机；云端模式：生成前会明确显示发送目标；\n'
            + '· API Key 保存后加密进本机凭证仓（只留 secretRef），不随云同步与数据导出；\n'
            + '· 点击下方任意后端页签即可选定「当前后端」并编辑对应参数，其他后端已填的值不会丢失。'}
        </HelpPopover>
      </div>
      <p className="text-10 mb-3 text-ink-500">不内置模型与权重；结果先进入候选，必须作者点「应用」才覆盖既有图片。</p>

      <div className="flex flex-wrap items-center gap-2 mb-3">
        <span className="text-11 text-ink-300">隐私模式：</span>
        <Button variant="toggle" shape="pill" size="sm" selected={cfg.mode === 'local'}
          onClick={() => setCfg(c => ({ ...c, mode: 'local' }))} title="只允许连接回环地址（127.0.0.1 / localhost / ::1）">
          本地模式（仅回环）
        </Button>
        <Button variant="toggle" shape="pill" size="sm" selected={cfg.mode === 'cloud'}
          onClick={() => setCfg(c => ({ ...c, mode: 'cloud' }))} title="允许外部地址；生成前会明确显示提示词与参考图将发送到哪里">
          云端模式（外部地址）
        </Button>
        <span className="text-10 text-ink-500 w-full">
          {cfg.mode === 'local'
            ? '本地模式：任何后端地址都必须是 127.0.0.1 / localhost / ::1 —— 外网与局域网地址会被拒绝。'
            : '云端模式：允许外部地址；每次生成前界面会写明提示词（与参考图）将发送到哪个服务。'}
        </span>
      </div>

      {/* 横向分段页签：点击直接切换 activeBackend，下方仅渲染当前后端配置 */}
      <div role="tablist" aria-label="选择插图后端" className="grid gap-1.5 sm:grid-cols-3 mb-3">
        {KINDS.map(k => {
          const reason = backendReason(cfg, k)
          const selected = cfg.activeBackend === k
          const okBackend = !reason
          return (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setCfg(c => ({ ...c, activeBackend: k }))}
              className={`text-left rounded-lg border px-3 py-2 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber ${selected
                ? 'border-amber/50 bg-amber/10 text-ink-100'
                : 'border-ink-700/80 bg-ink-900/40 text-ink-400 hover:border-ink-600'}`}
            >
              <div className="flex items-center gap-1.5 text-11 font-medium">
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${okBackend ? 'bg-success' : 'bg-ink-500'}`} aria-hidden />
                <span className={selected ? 'text-amber' : 'text-ink-200'}>{backendLabel(k)}</span>
                <span className={`ml-auto text-10 px-1.5 py-0.5 rounded border ${okBackend
                  ? 'border-success/30 text-success bg-success/10'
                  : 'border-ink-700 text-ink-500'}`}>
                  {selected ? '当前' : okBackend ? '已就绪' : '待完善'}
                </span>
              </div>
              <div className="mt-0.5 text-10 text-ink-500 truncate" title={reason || '参数完整，可直接使用'}>
                {reason || '参数完整，可点击选为当前后端'}
              </div>
            </button>
          )
        })}
      </div>

      {!cfg.activeBackend && (
        <p className="mb-2 text-10 text-amber">尚未选定当前后端；当前先预览 ComfyUI 参数，点击上方任意页签即可选定。</p>
      )}

      <div role="tabpanel">
        <IllustrationBackendFields cfg={cfg} activeKind={shownKind} onChange={setCfg} />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button variant="primary" size="sm" disabled={saving || !loaded} onClick={() => void save()}>
          {saving ? '保存中…' : '保存插图配置'}
        </Button>
        {cfg.activeBackend && (
          <Button variant="secondary" size="sm" disabled={saving || !loaded} onClick={() => setCfg(c => ({ ...c, activeBackend: '' }))}>
            取消选定后端
          </Button>
        )}
        <span className="text-10 text-ink-500">
          {ready.ok ? `「AI 生成」按钮已可用（${backendLabel(ready.kind!)}）。` : ready.reason}
        </span>
      </div>
    </Panel>
  )
}
