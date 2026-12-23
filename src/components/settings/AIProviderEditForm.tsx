import type { Dispatch, SetStateAction } from 'react'
import { Check, Cpu, FlaskConical, Globe, Loader2 } from 'lucide-react'
import { Button } from '@/components/common/Button'
import { SELECT_PLACEHOLDER } from '@/lib/constants'
import { SAMPLING_FIELDS, isOllamaSamplingChannel } from '@/lib/ai/modelSampling'
import { filterModels } from '@/lib/ai/modelFilter'
import SamplingUnavailable from '@/components/common/SamplingUnavailable'
import CustomHeadersEditor from '@/components/settings/CustomHeadersEditor'
import NumberField from '@/components/common/NumberField'
import { TestResultBar, TestingBar, ContextWindowField, TemperatureField, SamplingTransportField, StructureCapabilityField } from '@/components/settings/AIConfigFields'
import {
  type AIProvider, type AITestResult, type PlatformPreset,
  OPENCODE_GO_BASE, headersForPresetSwitch, protocolOf, WIRE_PROTOCOL_LABELS,
  webProtocolCorsNote, webProtocolCorsBadge, type WireProtocol, isLikelyLocalUrl,
} from '@/lib/ai'
import { WEB } from '@/lib/app/platform'
import { WEB_LOCAL_MODEL_NOTICE } from '@/lib/aiCore/localModelAccess'

interface Props {
  editing: AIProvider
  setEditing: Dispatch<SetStateAction<AIProvider | null>>
  applyProtocolSwitch: (next: WireProtocol) => void
  ollamaModels: string[]
  ollamaFilter: string
  setOllamaFilter: (v: string) => void
  fetchModels: (baseUrl: string) => void
  presetList: PlatformPreset[]
  fetchingOpenAI: boolean
  fetchModelsForProtocol: () => Promise<void>
  openaiModels: string[]
  openaiFilter: string
  setOpenaiFilter: (v: string) => void
  testing: boolean
  editResult: AITestResult | null
  saving: boolean
  saveEdit: () => Promise<void>
  runTest: () => Promise<void>
  onCancel: () => void
}

/** AI 模型配置 · 单条服务商编辑表单 */
export function AIProviderEditForm({
  editing, setEditing, applyProtocolSwitch,
  ollamaModels, ollamaFilter, setOllamaFilter, fetchModels,
  presetList, fetchingOpenAI, fetchModelsForProtocol,
  openaiModels, openaiFilter, setOpenaiFilter,
  testing, editResult, saving, saveEdit, runTest, onCancel,
}: Props) {
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-12">
        {protocolOf(editing) === 'ollama' ? (
          <span className="flex items-center gap-1 text-success"><Cpu size={13} /> 本地 Ollama</span>
        ) : editing.local ? (
          <span className="flex items-center gap-1 text-success"><Cpu size={13} /> 本地 · {WIRE_PROTOCOL_LABELS[protocolOf(editing)]}</span>
        ) : (
          <span className="flex items-center gap-1 text-info"><Globe size={13} /> 联网 · {WIRE_PROTOCOL_LABELS[protocolOf(editing)]}</span>
        )}
        {webProtocolCorsBadge(protocolOf(editing)) && (
          <span className="px-1.5 py-0.5 rounded text-10 border border-amber/40 text-amber">
            {webProtocolCorsBadge(protocolOf(editing))}
          </span>
        )}
      </div>

      <div>
        <label className="block text-11 text-ink-500 mb-1">所属类型（本地 / 联网）</label>
        <div className="inline-flex gap-2">
          <Button
            variant="toggle"
            size="sm"
            selected={protocolOf(editing) === 'ollama' || !!editing.local}
            disabled={WEB}
            title={WEB ? WEB_LOCAL_MODEL_NOTICE : '本机或局域网部署的引擎（一般免填 API 密钥，标签显示为「本地」）'}
            onClick={() => setEditing({ ...editing, local: true })}
          >
            <Cpu size={12} className="text-success" /> 本地模型
          </Button>
          <Button
            variant="toggle"
            size="sm"
            selected={protocolOf(editing) !== 'ollama' && !editing.local}
            disabled={protocolOf(editing) === 'ollama'}
            title={protocolOf(editing) === 'ollama' ? 'Ollama 协议默认归为本地；若为远程 OpenAI 兼容网关，请先切换接口协议' : '云端 / 远程服务（需要 API 密钥，标签显示为「联网」）'}
            onClick={() => setEditing({ ...editing, local: false })}
          >
            <Globe size={12} className="text-info" /> 联网模型
          </Button>
        </div>
        <p className="text-11 text-ink-500 mt-1 leading-relaxed">
          {protocolOf(editing) === 'ollama' || editing.local
            ? '当前按「本地模型」处理：列表显示绿色「本地」标签，一般免填 API 密钥。'
            : '当前按「联网模型」处理：列表显示蓝色「联网」标签，需要填写 API 密钥。'}
        </p>
        {!WEB && protocolOf(editing) !== 'ollama' && !editing.local && isLikelyLocalUrl(editing.baseUrl) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-2 rounded-md border border-amber/35 bg-amber/10 px-2.5 py-1.5 text-11 text-amber">
            <span>检测到本机 / 局域网地址，若无需密钥可归类为本地模型。</span>
            <Button
              variant="secondary"
              size="xs"
              onClick={() => setEditing({ ...editing, local: true })}
            >
              切换为本地模型
            </Button>
          </div>
        )}
      </div>

      <div>
        <label className="block text-11 text-ink-500 mb-1">显示名称</label>
        <input className="w-full bg-ink-800 border border-ink-700 rounded-lg text-ink-100 text-12 px-3 py-1.5 outline-none focus:border-amber/40 placeholder:text-ink-600" value={editing.name} onChange={e => setEditing({ ...editing, name: e.target.value })} placeholder="如：本地 llama3 / DeepSeek" />
      </div>

      <div>
        <label className="block text-11 text-ink-500 mb-1">接口协议</label>
        <select
          className="w-full bg-ink-800 border border-ink-700 rounded-lg text-ink-100 text-12 px-3 py-1.5 outline-none focus:border-amber/40"
          value={protocolOf(editing)}
          onChange={e => applyProtocolSwitch(e.target.value as WireProtocol)}
        >
          {(Object.keys(WIRE_PROTOCOL_LABELS) as WireProtocol[]).map(p => (
            <option key={p} value={p}>{WIRE_PROTOCOL_LABELS[p]}</option>
          ))}
        </select>
        <p className="text-11 text-ink-500 mt-1 leading-relaxed">
          决定请求路径、鉴权方式与消息结构（<span className="text-ink-600">选平台预设会自动带好；自建端点或远程 Ollama 在这里手动指定。切换会清空已拉取的模型清单与该端点的结构化输出确认。</span>）
        </p>
        {webProtocolCorsNote(WEB, protocolOf(editing)) && (
          <p className="text-11 text-amber mt-1 leading-relaxed">
            ⚠️ {webProtocolCorsNote(WEB, protocolOf(editing))}
          </p>
        )}
      </div>

      <div>
        <label className="block text-11 text-ink-500 mb-1">自定义系统提示词（可选 · 全局生效）</label>
        <textarea
          className="w-full bg-ink-800 border border-ink-700 rounded-lg text-ink-100 text-12 px-3 py-1.5 outline-none focus:border-amber/40 placeholder:text-ink-600 resize-none"
          rows={3}
          value={editing.systemPrompt ?? ''}
          onChange={e => setEditing({ ...editing, systemPrompt: e.target.value })}
          placeholder="对所有调用此模型的功能追加一段总体指令（如写作风格、人称、禁忌）。留空则按系统预设。"
        />
        <p className="text-11 text-amber mt-1 leading-relaxed">
          ⚠️ 这段提示词是「全局」的 —— 对所有调用该模型的 AI 功能一并生效（酒馆模式默认不接，需要时可在酒馆控制面板单独开启）。
          如果只想调整某一个具体功能，请到「模型设置 → AI 提示词」里改那个功能自己的提示词，不要写在这里。
          它会附加在各功能自带提示词之后，不覆盖、不影响原有的格式约束。
        </p>
      </div>

      <div>
        <div className="mb-1 flex flex-wrap items-baseline gap-x-2">
          <label className="block text-11 text-ink-500">文本生成微调（选填 · 全局生效）</label>
          <span className="text-11 text-ink-600">全部留空 ＝ 不下发，行为与原来完全一致</span>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {SAMPLING_FIELDS.map(f => {
            const usable = f.cloud || isOllamaSamplingChannel(editing)
            const val = editing.sampling?.[f.key]
            return (
              <div key={f.key}
                className={`rounded-lg border px-2.5 py-2 ${usable ? 'border-ink-700 bg-ink-900/40' : 'border-ink-700 bg-ink-900/20'}`}>
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className={`text-11 ${usable ? 'text-ink-300' : 'text-ink-600'}`}>{f.label}</span>
                  <span className="text-11 text-ink-600">推荐 {f.recommend}</span>
                  {!f.cloud && <span className="text-11 text-ink-600">仅 Ollama</span>}
                </div>
                {usable ? (
                  <NumberField
                    className="mt-1 w-full bg-ink-800 border border-ink-700 rounded-lg text-ink-100 text-12 px-2 py-1 outline-none focus:border-amber/40 placeholder:text-ink-600"
                    value={val}
                    min={f.min} max={f.max} step={f.step}
                    precision={String(f.step).includes('.') ? String(f.step).split('.')[1].length : 0}
                    allowEmpty
                    placeholder="留空 ＝ 不下发"
                    onChange={v => setEditing(prev => {
                      if (!prev) return prev
                      const cur = { ...(prev.sampling ?? {}) }
                      if (v === undefined || !Number.isFinite(v)) delete cur[f.key]
                      else cur[f.key] = v
                      return { ...prev, sampling: Object.keys(cur).length ? cur : undefined }
                    })}
                  />
                ) : (
                  <SamplingUnavailable className="mt-1" />
                )}
                <p className="mt-1 text-11 leading-relaxed text-ink-600">{f.effect}</p>
              </div>
            )
          })}
        </div>
        <p className="mt-1 text-11 leading-relaxed text-ink-600">
          温度另有独立入口（上面的「生成温度」档位）。这些参数只影响<b>文本生成效果</b>、不改动任何项目数据；
          结构化任务（需要解析成 JSON 的那些）不受影响 —— 那类固定走低温，且不使用这里的参数，以保证解析稳定。
          酒馆模式有自己的一套参数（控制面板里调），不受这里影响。
        </p>
      </div>

      {protocolOf(editing) === 'ollama' ? (
        <>
          <div>
            <label className="block text-11 text-ink-500 mb-1">Ollama 地址</label>
            <div className="flex gap-2">
              <input className="w-full bg-ink-800 border border-ink-700 rounded-lg text-ink-100 text-12 px-3 py-1.5 outline-none focus:border-amber/40 placeholder:text-ink-600" value={editing.baseUrl} onChange={e => setEditing({ ...editing, baseUrl: e.target.value })} placeholder="http://localhost:11434" />
              <Button variant="secondary" size="sm" onClick={() => fetchModels(editing.baseUrl)} className="shrink-0">获取本地模型</Button>
            </div>
          </div>
          {ollamaModels.length > 0 && (() => {
            const shown = filterModels(ollamaModels, ollamaFilter)
            return (
              <div>
                <div className="mb-1 flex flex-wrap items-baseline gap-x-2">
                  <label className="block text-11 text-ink-500">选择模型</label>
                  {ollamaFilter.trim() && (
                    <span className="text-11 text-ink-500">命中 {shown.length} / 共 {ollamaModels.length}</span>
                  )}
                </div>
                <input
                  className="mb-1 w-full bg-ink-800 border border-ink-700 rounded-lg text-ink-100 text-12 px-3 py-1.5 outline-none focus:border-amber/40 placeholder:text-ink-600"
                  value={ollamaFilter}
                  onChange={e => setOllamaFilter(e.target.value)}
                  placeholder="筛选模型名（空格分隔可多词，如 qwen 8b）"
                />
                <select className="w-full bg-ink-800 border border-ink-700 rounded-lg text-ink-100 text-12 px-3 py-1.5 outline-none focus:border-amber/40" value={shown.includes(editing.model) ? editing.model : ''} onChange={e => setEditing({ ...editing, model: e.target.value })}>
                  <option value="">{SELECT_PLACEHOLDER}</option>
                  {shown.map(m => <option key={m} value={m}>{m}</option>)}
                </select>
                {shown.length === 0 && (
                  <p className="text-11 text-ink-500 mt-1">没有匹配的模型 —— 换个关键词，或在下方手动填写。</p>
                )}
              </div>
            )
          })()}
          <div>
            <label className="block text-11 text-ink-500 mb-1">或手动填写模型名</label>
            <input className="w-full bg-ink-800 border border-ink-700 rounded-lg text-ink-100 text-12 px-3 py-1.5 outline-none focus:border-amber/40 placeholder:text-ink-600" value={editing.model} onChange={e => setEditing({ ...editing, model: e.target.value })} placeholder="需本机已 ollama pull" />
          </div>
        </>
      ) : (
        <>
          <div>
            <label className="block text-11 text-ink-500 mb-1">平台预设</label>
            <select
              className="w-full bg-ink-800 border border-ink-700 rounded-lg text-ink-100 text-12 px-3 py-1.5 outline-none focus:border-amber/40"
              value={presetList.find(p => p.baseUrl === editing.baseUrl && protocolOf(p) === protocolOf(editing))?.label ?? '自定义'}
              onChange={e => {
                const pre = presetList.find(p => p.label === e.target.value)
                if (pre && pre.baseUrl !== '') setEditing({ ...editing, baseUrl: pre.baseUrl, local: !!pre.local, protocol: protocolOf(pre), name: editing.name || pre.label, headers: headersForPresetSwitch(pre, editing.headers) })
                else if (pre && pre.baseUrl === '') setEditing({ ...editing, baseUrl: '', local: editing.local, name: editing.name, headers: headersForPresetSwitch(pre, editing.headers) })
              }}
            >
              {presetList.map(p => <option key={p.label} value={p.label}>{p.label}</option>)}
            </select>
            <p className="text-11 text-ink-500 mt-1">选「自定义」可手填任意接口地址，并在上方自由切换「本地模型 / 联网模型」。</p>
          </div>
          <div>
            <label className="block text-11 text-ink-500 mb-1">API 接口地址（baseUrl）</label>
            <div className="flex gap-2">
              <input className="w-full bg-ink-800 border border-ink-700 rounded-lg text-ink-100 text-12 px-3 py-1.5 outline-none focus:border-amber/40 placeholder:text-ink-600" value={editing.baseUrl} onChange={e => setEditing({ ...editing, baseUrl: e.target.value })} placeholder={protocolOf(editing) === 'anthropic' ? 'https://api.anthropic.com' : protocolOf(editing) === 'gemini' ? 'https://generativelanguage.googleapis.com' : 'https://api.deepseek.com/v1'} />
              <Button variant="secondary" size="sm" disabled={fetchingOpenAI || !editing.baseUrl.trim()} onClick={() => void fetchModelsForProtocol()} className="shrink-0" title="按当前接口地址拉取该端点可用的模型清单（Ollama / OpenAI / Anthropic / Gemini / Responses 均支持）">{fetchingOpenAI ? '获取中…' : '获取可用模型'}</Button>
            </div>
          </div>
          <CustomHeadersEditor
            providerId={editing.id}
            headers={editing.headers}
            isOpencodeGo={editing.baseUrl === OPENCODE_GO_BASE}
            onChange={headers => setEditing(prev => (prev ? { ...prev, headers } : prev))}
          />
          {openaiModels.length > 0 && (() => {
            const shown = filterModels(openaiModels, openaiFilter)
            return (
              <div>
                <div className="mb-1 flex flex-wrap items-baseline gap-x-2">
                  <label className="block text-11 text-ink-500">从端点获取的可用模型（{openaiModels.length} 个）</label>
                  {openaiFilter.trim() && (
                    <span className="text-11 text-ink-500">命中 {shown.length} / 共 {openaiModels.length}</span>
                  )}
                </div>
                <input
                  className="mb-1 w-full bg-ink-800 border border-ink-700 rounded-lg text-ink-100 text-12 px-3 py-1.5 outline-none focus:border-amber/40 placeholder:text-ink-600"
                  value={openaiFilter}
                  onChange={e => setOpenaiFilter(e.target.value)}
                  placeholder="筛选模型名（空格分隔可多词，如 qwen 32b）"
                />
                <select className="w-full bg-ink-800 border border-ink-700 rounded-lg text-ink-100 text-12 px-3 py-1.5 outline-none focus:border-amber/40" value={shown.includes(editing.model) ? editing.model : ''} onChange={e => setEditing({ ...editing, model: e.target.value })}>
                  <option value="">{SELECT_PLACEHOLDER}</option>
                  {shown.map(m => <option key={m} value={m}>{m}</option>)}
                </select>
                {shown.length === 0 && (
                  <p className="text-11 text-ink-500 mt-1">没有匹配的模型 —— 换个关键词，或在下方手动填写。</p>
                )}
                <p className="text-11 text-ink-500 mt-1">清单较长时用上面的筛选框按名字定位最快；也可在下方手动填写。</p>
              </div>
            )
          })()}
          <div>
            <label className="block text-11 text-ink-500 mb-1">{protocolOf(editing) === 'anthropic' ? 'Anthropic API 密钥（x-api-key）' : protocolOf(editing) === 'gemini' ? 'Gemini API 密钥（x-goog-api-key）' : 'API 密钥'}</label>
            <input type="password" className="w-full bg-ink-800 border border-ink-700 rounded-lg text-ink-100 text-12 px-3 py-1.5 outline-none focus:border-amber/40 font-mono placeholder:text-ink-600" value={editing.apiKey} onChange={e => setEditing({ ...editing, apiKey: e.target.value })} placeholder={editing.secretRef ? '已安全保存，留空保持不变（填新值可覆盖）' : '密钥只存本机，不随云盘同步'} />
            {editing.secretRef && !editing.apiKey && (
              <div className="mt-1 flex items-center justify-between gap-2 text-10 text-ink-400">
                <span>已加密存入本机凭证仓{editing.keyMask ? `（${editing.keyMask}）` : ''}，留空保持不变</span>
                <button
                  type="button"
                  className="text-red hover:underline cursor-pointer"
                  onClick={() => setEditing({ ...editing, apiKey: '', secretRef: undefined, keyMask: undefined })}
                >
                  清除已存密钥
                </button>
              </div>
            )}
          </div>
          <div>
            <label className="block text-11 text-ink-500 mb-1">模型名称</label>
            <input className="w-full bg-ink-800 border border-ink-700 rounded-lg text-ink-100 text-12 px-3 py-1.5 outline-none focus:border-amber/40 placeholder:text-ink-600" value={editing.model} onChange={e => setEditing({ ...editing, model: e.target.value })} placeholder="如 deepseek-chat / qwen-plus / glm-4-flash" />
          </div>
        </>
      )}

      <ContextWindowField
        value={editing.contextWindow}
        local={protocolOf(editing) === 'ollama' || !!editing.local}
        onChange={v => setEditing(prev => (prev ? { ...prev, contextWindow: v } : prev))}
      />

      <TemperatureField
        value={editing.temperature}
        local={protocolOf(editing) === 'ollama' || !!editing.local}
        model={editing.model}
        onChange={v => setEditing(prev => (prev ? { ...prev, temperature: v } : prev))}
      />
      <SamplingTransportField
        providerId={editing.id}
        model={editing.model}
        checked={!!editing.disableSampling}
        onChange={v => setEditing(prev => (prev ? { ...prev, disableSampling: v } : prev))}
      />

      <StructureCapabilityField
        structured={editing.structuredOutput}
        reasoningWithStructure={editing.reasoningWithStructure}
        protocol={protocolOf(editing)}
        onChange={patch => setEditing(prev => (prev ? { ...prev, ...patch } : prev))}
      />

      {testing && <TestingBar model={editing.model} />}
      {!testing && editResult && <TestResultBar r={editResult} />}

      <div className="flex items-center gap-2 pt-1">
        <Button onClick={saveEdit} disabled={saving || testing} variant="primary" size="md">
          <Check size={12} /> 保存
        </Button>
        <Button onClick={runTest}
          disabled={testing}
          title="不必先保存，直接用当前填写的配置发起一次最小对话" variant="secondary" size="md">
          {testing ? <Loader2 size={12} className="animate-spin" /> : <FlaskConical size={12} />}
          {testing ? '测试中…' : '测试此配置'}
        </Button>
        <Button variant="secondary" size="md" onClick={onCancel} className="ml-auto">取消</Button>
      </div>
    </div>
  )
}
